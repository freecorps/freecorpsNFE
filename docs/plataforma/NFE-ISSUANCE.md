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

A montagem segue o MOC 7.0 e valida pelo PL 010i fixado, como a importação
([NFE-SCHEMAS.md](NFE-SCHEMAS.md)). `vItem` e `vNFTot` da NT 2025.002 (RTC)
ficam fora da montagem até passarem a ser exigidos, em 29/03/2027 na
homologação e 26/04/2027 na produção.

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

O conjunto fechado de cada regime nesta entrega (`ACCEPTED` no código): o
regime normal (CRT 3) e o Simples Nacional (CRT 1), lido do perfil NF-e da
empresa, nunca do pedido. Grupo fora do conjunto do regime é recusado com
`NFE_ISSUE_GROUP_UNSUPPORTED`; operação fora do recorte, com
`NFE_ISSUE_OPERATION_UNSUPPORTED`; CRT 2 e 4, no perfil, com
`NFE_PROFILE_INVALID`.

| Grupo         | Aceito                                                                                                           | Fica de fora                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| ICMS, CRT 3   | `ICMS00` e `ICMS20` com `modBC` 3; `ICMS40` com CST 40 e 41                                                      | ST (10, 30, 60, 70), suspensão (50), diferimento (51), 90, FCP e desoneração |
| ICMS, CRT 1   | `ICMSSN102` com CSOSN 102, 103, 300 e 400, no campo `cst` do pedido                                              | Crédito (101, 201), ST (202, 203, 500) e 900                                 |
| PIS e COFINS  | Alíquota (CST 01, 02) e não tributado (04, 06, 07, 08, 09); no CRT 1, também `Outr` por alíquota com CST 49 e 99 | ST (05), por quantidade e os demais `Outr`                                   |
| IBS e CBS     | CST 000, `cClassTrib` 000001: `gIBSCBS` no CRT 3 e no CRT 1 com regime regular; `gTribSN` no CRT 1 sem ele       | Os demais CST e classificações, diferimento, devolução e redução             |
| Atividade     | CRT 1: `cAtivSN` 01 (revenda de mercadoria)                                                                      | 02, 03, 04 e 90, que não são venda pelo CFOP 5102                            |
| IPI e II      | —                                                                                                                | Os grupos inteiros; `vIPI` e `vII` saem zerados                              |
| Transporte    | `modFrete` 0 (por conta do emitente) e 9 (sem frete), sem transportadora nem volumes                             | Frete do destinatário e de terceiros                                         |
| Pagamento     | `tPag` 01, 02, 05, 15 e 16, soma igual a `vNF`                                                                   | Cartão e PIX (pedem o grupo `card`), 90, 99 e troco                          |
| Intermediador | `indIntermed` 0                                                                                                  | `infIntermed`                                                                |

A troca de grupo por regime segue as regras 590 e 591 do MOC: CST de ICMS no
Simples e CSOSN no regime normal são rejeitados pelo autorizador, e aqui antes
de reservar número. Os CSOSN ficam no mesmo campo `cst` porque os códigos (três
dígitos) não colidem com os CST e o regime já diz qual tabela vale.

O IBS e a CBS do Simples seguem a NT 2026.005, item 2.3, e dependem da opção da
empresa, que fica no perfil NF-e (`regularIbsCbs`) e nunca no pedido:

- **Sem regime regular**, cada item leva `gTribSN` (`ibsCbsSimples` no pedido),
  com as alíquotas efetivas, e a nota leva os totais dele. A obrigatoriedade
  começa nas notas de **01/03/2027**, pela data de Brasília: a ADR 0016, §2, e a
  ADR 0015 dão 01/01/2027, e o
  [Ato Conjunto RFB/CGIBS nº 27/2026](https://www.cgibs.gov.br/upload/arquivos/202612/23212123-ato-conjunto-rfb-cgibs-27pdf-261223-212048.pdf)
  a fixou para todos os documentos (art. 1º, § 1º, do Ato nº 4/2026). Antes dela o grupo é
  opcional, em todos os itens ou em nenhum; sem ele, a nota sai sem `IBSCBSTot`.
  Depois, o pedido sem o grupo é recusado aqui, mesmo que a regra UB12-10 ainda
  não rejeite o Simples: em 27/12/2026 ela só valia para o CRT 3 na homologação
  e estava sem data na produção.
- **Com regime regular**, a nota leva `tpRegimeIBSCBS` 1 e o `gIBSCBS` do CRT 3,
  obrigatório desde que a opção é salva no perfil.

PIS e COFINS do Simples vão por `Outr` com CST 49 ou 99, como orienta a
SEFAZ-PB para o Simples, em geral com base, alíquota e valor zerados; a
conferência é a mesma do `Aliq`.

No CRT 3, `pis` e `cofins` são obrigatórios no pedido em qualquer data. A NT
2025.002 v1.62 deixa de exigir os dois grupos na nota emitida de 2027 em diante
(Q01-20 e S01-20, exceção 2), e as contribuições acabam em 01/03/2027: a partir
daí, falta decidir se o pedido passa a omiti-los. As alíquotas de IBS e CBS não
são comparadas com as vigentes; quem recusa é o autorizador (UB18-10, UB37-10 e
UB56-20), que até 28/02/2027 aceita as de 2026 e as de 2027.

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
- **Zero no item é recusado, não omitido.** `freight`, `insurance`, `discount` e
  `other` do item são `TDec_1302Opc` no XSD, que não aceita zero: sem valor, o
  campo fica ausente. `"0"` e `"0.00"` respondem `NFE_ISSUE_VALUE_INVALID` com o
  campo, antes de reservar número (ADR 0016, §1), porque a montagem escreve o
  que o pedido diz e não descarta campo informado. Os totais continuam em
  `0.00`.
- A base do IBS/CBS não é comparada com o `vProd`: a NT 2026.008 retirou a
  regra UB16-10.
- O valor do `gTribSN` não é comparado com um produto: a NT 2026.005 não diz a
  base da alíquota efetiva nem tem regra para ela. Só o valor diferente de zero
  com alíquota zero é recusado; os totais seguem a soma exata (W59i-10 e
  W59j-10).

A recusa é um `NfeError` com `code` e `field` (o caminho no pedido, como
`items[0].icms.amount`); a API e o SDK respondem o caminho com pontos do
contrato, `items.0.icms.amount`. Os códigos são `NFE_ISSUE_*`; os de forma são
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
numeração e as emissões, mas não emite. O detalhe baixa cada XML que a emissão
lista, com o mesmo ticket dos originais ([DOCUMENTS.md](DOCUMENTS.md)).
Decisões que o código não mostra:

- **Escopos próprios.** `nfe:issue` emite e lê; `nfe:cancel` cancela,
  inutiliza e lê. `documents:issue` e `documents:cancel` são da NFS-e e não
  alcançam a NF-e: sem o escopo na concessão do projeto a empresa responde
  `NOT_FOUND`, com `reason` `SCOPE_NOT_GRANTED`; com ele na concessão e fora
  da chave, `SCOPE_DENIED`. Membros seguem os papéis da NFS-e; perfil e número inicial, só Proprietário e
  Administrador.
- **Numeração no painel (#1254).** O número digitado pertence à série que
  estava na tela: se ela deixa de estar livre durante a edição, o formulário o
  descarta e pede nova escolha, porque o servidor aceitaria gravá-lo em outra
  série livre.
- **Produção recusada antes de tudo.** `NFE_ISSUANCE_PRODUCTION_UNAVAILABLE`
  sai logo depois de identificar o chamador, antes de olhar a empresa, e o
  `environmentServed` não atende os escopos NF-e fora do sandbox. Nada aqui lê
  `FNFE_ISSUANCE_FISCAL` nem as liberações da NFS-e e da captura.
- **Logomarca do DANFE (#1129).** Proprietário e Administrador enviam e
  retiram a logo no painel, com o perfil NF-e salvo; não há rota REST. O envio
  (`nfeLogoWorker.setLogo`) confere a imagem com o gerador antes de gravar e
  recusa o arquivo cortado. A
  imagem fica no próprio registro (`nfeLogos`, até 128 KB), sem arquivo no
  storage para ficar órfão, e sai com a empresa e no expurgo. Só o DANFE da
  NF-e emitida aqui a usa; a emissão não a lê nem a congela no snapshot, então
  trocar a logo muda também o DANFE das notas já emitidas
  ([DANFE.md](DANFE.md#logomarca)).
- **Empresa arquivada recusa antes do perfil.** `COMPANY_ARCHIVED` só vale para
  pedido novo: a repetição é respondida, e cancelar e inutilizar continuam
  ([OPERATIONS.md](OPERATIONS.md#empresa-arquivada)).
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
  o mesmo `nfeProc` antes ou depois converge para ele. O documento fica marcado
  como emitido e, por isso, fora dos recebidos do Início e da camada fria
  (prova: `platform/convex/nfeIssuance.test.ts` › "a NF-e emitida fica fora dos
  recebidos do Início e continua na lista, antes ou depois de importada
  (#1524)"). A emitida antes da #1524 não ganhou a marca: só a recebe se for
  reprocessada ou cancelada, e a emissão só existe no Sandbox. A denegação fica
  só entre os artefatos da emissão.
- **A linha pesa o que a nota pesa (#1412).** O snapshot (até 256 KiB) fica na
  linha da emissão, então ler a linha é ler a nota, mesmo quando só o resumo
  aparece. Por isso a página da lista tem teto de bytes, e sai menor que o
  `limit` quando as notas são grandes; a dos cancelamentos retidos, que parte
  do pedido e não da nota, traz no máximo 10. Uma faixa de 20 notas no tamanho máximo
  são 5 MiB: a página lê cada faixa uma vez, e o worker usa a linha já lida em
  vez de buscá-la de novo, senão a transação passa dos 16 MiB do Convex e a
  inutilização homologada não conclui.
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
  número) e as demais rejeições são definitivas no primeiro envio, e num reenvio
  dependem da chave (próximo item); 108, 109, 286, 656 e 999 esperam sem gastar
  a nota; 103 guarda o recibo. Consulta: só a 217 com o `chNFe`
  ecoado igual libera o reenvio dos mesmos bytes; nota cancelada (101, 151,
  155), 562, 613 e qualquer outra coisa ficam incertas, porque nada aqui
  cancela. Todo `protNFe` precisa ter a chave e o `tpAmb` 2 da emissão, e o
  aceito precisa repetir o `digVal` do XML guardado; o `nfeProc` leva os bytes
  do `protNFe` como o fisco os mandou.
- **Rejeição depois de um envio incerto (#1405).** A rejeição de um reenvio, na
  resposta ou no recibo, não prova que o envio anterior falhou. A tentativa a
  guarda, não envia mais nada e consulta a chave na hora: a nota achada é
  publicada. A 217 dessa consulta não basta para rejeitar, porque só repete a que
  liberou o reenvio segundos antes, e a chave de um lote em processamento
  também responde 217. A emissão só vira `rejected`, com o webhook e o número
  livre para inutilizar, se a chave continua ausente passada a espera de
  `RESEND_REJECTION_CONFIRM_MS`; até lá fica em `processing`
  (`NFE_REJECTION_UNCONFIRMED`). A espera é margem da plataforma: o fisco não dá
  prazo máximo para um lote. Trocar ou perder o A1 durante a espera pausa a
  operação com `ACCESS_REVOKED`, como em qualquer envio incerto. Um A1 trocado,
  vencido ou revogado não volta a ser o ativo, e enviar o mesmo arquivo cria
  outro: a operação não retoma, e o número fica retido.
- **Um runtime para os três.** A abertura do A1 e a chamada cortada no lease
  ficam em `platform/convex/lib/nfeSefazRuntime.ts`; a autorização, o
  cancelamento e a inutilização passam por ali, e uma correção nele vale
  para os três.

Prova: `packages/fiscal-nfe/issuance-sefaz.test.ts` (pedidos e leitura de cada
cStat) e `platform/convex/nfeIssuanceHomologation.test.ts` (gate, recusas
antes do número, autorização, resposta perdida, duplicidade, 539, reenvio só
depois da 217, recibo, rejeição num reenvio, serviço parado, empresa retirada e
o cofre), com transporte controlado e A1 sintético. Autorização real em homologação é outra
prova (ADR 0016, §9).

## Cancelamento e inutilização

Entradas: `POST /v1/nfe-issuances/{issuanceId}/cancellation` e
`.../voiding` (REST e `client.nfes.cancelIssuance` e `voidIssuance` no SDK,
escopo `nfe:cancel`), e no painel o detalhe da emissão e a lista de
inutilizações, com um diálogo de confirmação antes do envio. Os dois pedidos criam uma operação, como a emissão, e passam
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
  a rejeição local depois da reserva, que não tem chave. A série da faixa tem o
  limite do perfil: fora de 0 a 889, a recusa é da série
  (`NFE_VOIDING_INVALID`, `field: "series"`), e não do número (#1334). A chave de API
  inutiliza só o número de uma emissão rejeitada do próprio projeto; a faixa
  (até 20 números) é do painel, com Proprietário ou Administrador, e pode
  cobrir emissões de vários projetos da empresa. Por isso a emissão lista e
  baixa os XML da inutilização só quando todos os números dela são do mesmo
  projeto; numa faixa entre projetos, cada emissão mostra só o estado e o
  protocolo, no painel e na API. A faixa, a justificativa e os XML ficam na
  lista de inutilizações do painel, com ticket próprio (`voidingTicket`): é o
  único download da faixa entre projetos e do pedido rejeitado ou encerrado,
  que nenhuma emissão aponta mais. A lista é paginada até a mais antiga,
  porque só a linha dela encerra uma inutilização retida (#1255). Cada projeto
  recebe o webhook da sua emissão.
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
retidos; retomar reconsulta antes de qualquer reenvio.

### Encerrar uma retenção (#919)

241 e 256 (`NFE_VOIDING_CONFLICT`), `NFE_VOIDING_REJECTED_AFTER_RESEND` e
`NFE_EVENT_MISMATCH` nunca se resolvem sozinhos: cada nova tentativa repete o
impasse. O worker guarda no pedido o código e a resposta do autorizador
(`hold`), e o painel mostra o pedido retido e o motivo. Proprietário ou
Administrador encerram a retenção (`nfeIssuanceConsole.releaseHold`) com a
evidência que conferiram no autorizador. Decisões que o código não mostra:

- **Só pessoa, só com a operação pausada.** A chave de API não encerra: a
  decisão desfaz a recusa da plataforma de adivinhar, e por isso fica com o
  papel que já pede a faixa (ADR 0016, §8). Com a operação ainda tentando, a
  decisão correria com uma tentativa; o painel pede para aguardar ou pausar em
  Operações.
- **A retenção precisa ser a última resposta.** A última tentativa fechada tem
  de ter terminado no código da retenção. Uma pausa no meio de um reenvio
  fecha a tentativa como `PAUSED_BY_USER`, e a resposta que chegasse depois
  seria descartada: encerrar ali liberaria números que o fisco pode ter
  acabado de inutilizar. O mesmo vale para uma tentativa posterior que
  terminou de outro jeito. Nesses casos a resposta é `NFE_HOLD_STALE`, e o
  painel pede para retomar a operação e reconciliar de novo.
- **Fecha como rejeição, sem tocar no fisco.** O pedido vira `rejected` com
  `NFE_HOLD_RELEASED`, a operação termina `failed` com o mesmo código e sem
  incerteza (senão o arquivamento a frio esperaria para sempre), a nota segue
  `authorized` ou os números voltam a `rejected` sem `voidingId`, e sai o
  webhook de rejeição de sempre. O app consumidor já trata esse desfecho: a
  forma da REST e do SDK não muda, e a referência das rotas explica o código. Nada se reenvia, e o XML assinado, as respostas e as
  tentativas ficam.
- **A evidência fica no pedido.** A referência de quem decidiu, quando, o
  texto da evidência e o código retido ficam em `release`. O nome não é
  copiado: o painel o resolve pela membership e, quando a pessoa sai da
  organização, mostra só que ela não é mais membro. A auditoria operacional
  não guarda texto livre e registra só o ator, a ação e o código retido. Repetir a decisão
  responde `reused`, sem segunda auditoria nem webhook.
- **A retida é avisada, por mais antiga que seja (#1281).** O aviso acima das
  emissões da empresa e o detalhe da emissão levam à lista só das retidas
  (`voidings` com `held`), a única que não depende de folhear o histórico. Ela
  tem índice próprio, que a acha sem ler os outros pedidos. Os dois aparecem
  também para quem não decide, que precisa saber a quem pedir. O detalhe diz
  só que o pedido está retido: a faixa e o motivo ficam na lista, porque podem
  ser de emissões de outros projetos.
- **O cancelamento retido também é avisado (#1307).** Ele é de uma nota só e se
  encerra no próprio detalhe dela (#1301), mas na lista a nota aparece como
  "Autorizada". O aviso abre a nota, quando é uma, ou filtra a lista pelas que
  têm cancelamento retido. Esse filtro é só do painel: a retenção não é um
  estado da emissão e continua fora da REST.
- **Encerrar não prova o que o fisco tem.** Num `NFE_EVENT_MISMATCH` a nota
  pode estar cancelada no autorizador por outro evento; o painel continua
  mostrando `authorized` até um cancelamento registrado aqui.

Prova: `platform/convex/nfeEventsHomologation.test.ts` › "encerramento da
retenção por decisão (#919)".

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
