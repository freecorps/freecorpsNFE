# Primeira entrega de emissão de NF-e 55

Data: 10/12/2026 · Status: **Aceita** pelo dono do projeto em 10/12/2026, na
[#11](https://github.com/freecorps/freecorpsNFE/issues/11), com as
recomendações do levantamento publicado na issue.

Esta ADR fixa o recorte, a arquitetura e os gates da primeira entrega de
emissão de NF-e modelo 55. Ela não habilita emissão: cada fatia abaixo tem
issue, contrato e prova próprios, e a produção fiscal fica fora desta
entrega.

## Contexto

A plataforma importa e captura NF-e 55 e emite NFS-e nacional, com validade
fiscal em produção para a empresa que libera a emissão
([ADR 0013](0013-emissao-fiscal-no-site.md)). Ela não emite NF-e. A
[ADR 0015](0015-documentos-fiscais-alem-da-nfe-55.md), §2, deixou a emissão
de NF-e 55 em definição na #11 e a de NFC-e para depois dela, com ADR
própria.

O levantamento de 10/12/2026 na #11 achou reaproveitável:

- o runtime do motor em actions `"use node"`
  ([ADR 0001](0001-runtime-do-motor.md));
- o cofre A1 ([ADR 0003](0003-cofre-de-certificados-da-plataforma.md)) e o
  transporte mTLS de `platform/convex/lib/certificateTransport.ts`, que a
  captura já usa com o Ambiente Nacional;
- o parser, o XSD e a verificação de assinatura da NF-e 4.00 com IBS/CBS em
  `packages/fiscal-nfe`, e o DANFE de `packages/fiscal-nfe/src/danfe/`;
- o assinador de `packages/fiscal-nfse/src/signer.ts`, que já tem o perfil
  `rsa-sha1` usado pela NF-e;
- o padrão de estados, numeração, snapshot e reconciliação da emissão NFS-e
  ([ISSUANCE.md](../plataforma/ISSUANCE.md#estados)).

Não existem: a montagem do `infNFe` a partir de um pedido, a chave de acesso
gerada para emissão, os web services da SEFAZ autorizadora, os eventos de
cancelamento e inutilização da NF-e e qualquer gate de NF-e.

## Decisão

### 1. Recorte

- **Emitente.** Uma empresa declarada, com inscrição estadual ativa,
  credenciada como emissora de NF-e na sua UF e com A1 do próprio CNPJ no
  cofre. A escolha do primeiro emitente que vai à homologação é do dono e
  não bloqueia as fatias que não falam com o fisco.
- **UF e autorizador.** Uma só, a do primeiro emitente. A tabela de
  endpoints guarda só o autorizador dessa UF; outra UF é recusada antes de
  reservar número, com erro próprio.
- **Regime.** Um só, o do primeiro emitente, lido do perfil da empresa.
  Até essa escolha, as fatias sem fisco cobrem o CRT 3 (regime normal), que
  já exige o grupo IBS/CBS e concentra a maior parte do mapeamento. Se o
  emitente for do Simples Nacional (CRT 1), os grupos CSOSN entram como
  mudança pequena, porque a plataforma não calcula tributo (item 2). O
  conjunto de grupos de ICMS e de PIS/COFINS aceitos fecha na fatia de
  montagem, contra o MOC vigente; grupo fora dele é recusado antes de
  reservar número. Outro regime é recusado do mesmo jeito.
- **Operação.** Venda de mercadoria dentro da UF para destinatário
  contribuinte identificado por CNPJ: CFOP 5102, `finNFe` 1, `idDest` 1,
  `tpNF` 1, sem substituição tributária, FCP, DIFAL, importação, exportação
  ou NF-e referenciada; frete por conta do emitente ou sem frete; pagamento
  informado pelo integrador.
- **Fora da primeira entrega**: outras UFs, operação interestadual,
  consumidor final não contribuinte, devolução, transferência, remessas,
  carta de correção, contingência (EPEC e SVC), manifestação do destinatário,
  NFC-e e cálculo tributário.

### 2. O que o integrador informa e o que a plataforma confere

O integrador informa destinatário, itens (código, descrição, NCM, CFOP,
unidade, quantidade, valor unitário e total), os grupos tributários de cada
item com CST ou CSOSN, bases, alíquotas e valores de ICMS, PIS, COFINS e
IBS/CBS, o transporte e o pagamento. Valores entram como texto decimal exato,
com os helpers de `packages/fiscal-core`.

A plataforma confere forma, leiaute e coerência: totais de cada item,
somatórios do `ICMSTot` e do `IBSCBSTot`, conjunto de grupos aceito pelo
regime e pela operação, e as regras do MOC que não dependem de cadastro do
fisco. Ela não escolhe CST, não calcula base nem imposto e não consulta
cadastro de contribuinte do destinatário. A responsabilidade pelos valores é
da empresa emitente, como em qualquer emissor.

O grupo IBS/CBS segue a NT 2025.002 como a importação já a lê. Para a NF-e
55 do regime normal, a emissão com IBS e CBS é obrigatória desde 03/08/2026;
para o Simples Nacional, a partir de 01/01/2027 (Ato Conjunto RFB/CGIBS nº
4/2026, art. 1º, I e § 1º). A fatia de montagem confere a
versão vigente da NT e o tratamento de nota sem o grupo antes de começar.

### 3. Arquitetura

- **Núcleo puro em `packages/fiscal-nfe`.** Pedido normalizado → `infNFe`
  4.00, chave de acesso, assinatura XMLDSig enveloped RSA-SHA1 sobre
  `infNFe` e validação pelo XSD oficial e pelo parser da importação antes de
  qualquer envio. Sem Convex, sem rede e sem certificado real nos testes,
  como `packages/fiscal-nfse` ([ADR 0004, §1](0004-motor-de-emissao-nfse.md#1-núcleo-puro-em-packagesfiscal-nfse)).
- **Transporte injetado.** Os web services `NFeStatusServico4`,
  `NFeAutorizacao4`, `NFeRetAutorizacao4`, `NFeConsultaProtocolo4`,
  `NFeRecepcaoEvento4` e `NFeInutilizacao4` montam e leem envelopes no
  pacote; a chamada mTLS fica na action, com `certificateRequest` e origens
  fixas da configuração, nunca do pedido.
- **Plataforma.** Tabelas, mutation que aceita o pedido e reserva número,
  worker e reconciliação em `platform/convex`, separados da emissão NFS-e,
  com o mesmo modelo de operação, outbox de webhooks e uso.
- **Documento emitido.** O `nfeProc` autorizado entra no acervo pelo mesmo
  caminho da NF-e importada: `model: "55"`, o mesmo `payload.kind`, XML
  original preservado. A identidade é a mesma da importação (organização,
  empresa, ambiente, modelo e chave), então importar depois o mesmo `nfeProc`
  converge para o documento emitido em vez de criar outro. O DANFE sai dele
  sem trabalho novo e não é requisito da entrega.

### 4. Numeração, chave e idempotência

- **Série e número** por empresa, ambiente e série, reservados na mesma
  mutation que aceita o pedido e cria a emissão, como `dpsSequences`. Série
  do perfil entre 0 e 889; o número inicial é configurado pelo Proprietário
  ou Administrador e trava na primeira reserva, como o da DPS.
- **Chave de acesso** com `cUF`, ano e mês de `dhEmi`, CNPJ, modelo, série,
  número, `tpEmis` 1, `cNF` aleatório diferente do número e dígito
  verificador, calculada e gravada no snapshot antes da primeira
  transmissão, junto com o XML assinado. A transmissão repete sempre os
  mesmos bytes; nenhuma tentativa remonta o XML de um número reservado.
- **Chave e CNPJ alfanumérico.** O dígito usa `accessKeyDigit` de
  `packages/fiscal-core`, que já segue a NT Conjunta 2025.001 para CNPJ
  alfanumérico. `dhEmi` é hora de Brasília, e o ano e mês da chave saem dele.
- **Idempotência** por projeto e chave de idempotência, como a NFS-e: repetir
  o pedido devolve a emissão original sem reservar outro número.
- **Timeout não prova falha.** Resposta ambígua leva a consulta pela chave
  (`NFeConsultaProtocolo4`) antes de qualquer reenvio. "Duplicidade de NF-e"
  é resolvida pela mesma consulta, conferindo o digest do protocolo com o do
  XML guardado. Só a consulta conclusiva de que a nota não existe libera o
  reenvio dos mesmos bytes.
- **Número rejeitado** não volta ao estoque nem é reaproveitado com outro
  XML: fica com a emissão rejeitada e vai para a inutilização (item 6).
  Número denegado fica consumido pelo fisco e não é inutilizado.

### 5. Estados

```
processing ──▶ authorized ──▶ cancelled
     │
     ├──────▶ rejected ──▶ voided
     │
     └──────▶ denied
```

`processing` cobre fila, envio, espera do recibo e reconciliação; `rejected`
é rejeição definitiva do fisco ou erro local depois da reserva; `voided` é o
número rejeitado já inutilizado; `denied` é a denegação, que o fisco registra
e não se desfaz. A operação pausada deixa a emissão em `processing`, e
retomar reconcilia antes de reenviar, como na NFS-e. API, webhook e console
só mostram `authorized`, `cancelled`, `voided` ou `denied` depois da resposta
do fisco persistida; o `tpAmb` do XML, do protocolo e dos eventos concorda
com o ambiente da emissão. Tentativas, protocolos e eventos são acrescentados,
nunca sobrescritos, e toda tabela nova ganha classe de guarda em
`platform/convex/lib/retentionClasses.ts`.

### 6. Eventos da primeira entrega

- **Autorização** síncrona (`indSinc=1`). Se o autorizador responder com
  recibo, a operação consulta o recibo; sem resposta conclusiva, consulta a
  chave.
- **Cancelamento** (evento 110111) de nota autorizada, dentro do prazo do
  autorizador, com o protocolo da autorização. Rejeição do cancelamento deixa
  a nota autorizada; novo pedido sai com a sequência seguinte do evento.
- **Inutilização** de números rejeitados e de faixas que o Proprietário ou o
  Administrador pedir, com justificativa, só para números que a plataforma
  sabe não autorizados.
- **Contingência** não existe nesta entrega: com o autorizador fora do ar, a
  operação espera e reconcilia, sem emitir em EPEC nem SVC. O limite aparece
  no documento da emissão e na resposta da API.

### 7. Ambientes e gates

Os gates da NF-e são próprios e não herdam os da NFS-e nem os da captura
([ADR 0015, §5](0015-documentos-fiscais-alem-da-nfe-55.md#5-gates-de-ambiente)):

- **Sandbox simulado** para toda empresa no ambiente `sandbox`, com um
  provedor simulado no molde do da NFS-e. O XML simulado sai com `tpAmb` 2 e
  os textos obrigatórios de homologação, sem validade fiscal.
- **Homologação da SEFAZ**, ainda no ambiente `sandbox`, só para as empresas
  de uma lista do deployment, sob uma chave de transporte própria (no molde
  de `FNFE_NFSE_SANDBOX_TRANSPORT` e `FNFE_NFSE_RESTRICTED_COMPANIES`). Não há
  liberação pelo console nem por API key; a lista é mudança de configuração
  do deployment, que pede confirmação do dono.
- **Produção fiscal** fica fora desta entrega. Quando vier, terá ADR ou
  emenda própria, corte geral próprio e liberação por empresa no console, no
  molde da ADR 0013, sem reaproveitar `FNFE_ISSUANCE_FISCAL`. O ambiente
  `production` recusa a emissão de NF-e com erro próprio até lá.

O servidor confere ambiente, empresa, perfil e gate antes de reservar número,
montar o XML ou pedir o certificado.

### 8. Contrato e acesso

- Recurso REST próprio de emissão NF-e, separado do da NFS-e, com
  `Idempotency-Key` obrigatória, e métodos correspondentes no SDK. Mudança
  aditiva no contrato e no changelog.
- **Escopos próprios** de emitir e de cancelar ou inutilizar NF-e. Os escopos
  `documents:issue` e `documents:cancel` de hoje servem à NFS-e e não passam
  a emitir NF-e: uma chave existente só emite NF-e depois de ganhar o escopo
  novo. Os nomes saem na fatia da plataforma.
- **Papéis** iguais aos da emissão NFS-e para emitir e cancelar; perfil,
  número inicial e inutilização de faixa só com Proprietário ou
  Administrador.
- Webhooks com eventos próprios da emissão NF-e, sem mudar os da NFS-e.

### 9. Prova por etapa

| Etapa                | Prova exigida                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Montagem             | XML do corpus sintético (CNPJ fictício com dígito válido) válido no XSD oficial, aceito pelo parser da importação e com assinatura verificada localmente    |
| Sandbox simulado     | Idempotência, reserva concorrente, timeout sem segunda nota, casos negados de papel, escopo e concessão, isolamento entre organizações, projetos e empresas |
| Homologação da SEFAZ | Protocolo de autorização, cancelamento e inutilização devolvidos pelo autorizador em `tpAmb` 2, guardados como evidência restrita                           |
| Produção             | Fora desta entrega                                                                                                                                          |

Assinatura válida, aceite local, autorização em homologação e autorização em
produção são provas diferentes; uma não substitui a seguinte.

## Fatias

1. Esta ADR e as issues das fatias seguintes.
2. Montagem, chave e assinatura em `packages/fiscal-nfe`, com corpus
   sintético ([#592](https://github.com/freecorps/freecorpsNFE/issues/592)).
3. Emissão no sandbox simulado: perfil NF-e da empresa, tabelas, reserva,
   worker, provedor simulado, REST, SDK, webhooks e console
   ([#593](https://github.com/freecorps/freecorpsNFE/issues/593)).
4. Transporte de homologação da SEFAZ da UF escolhida, atrás da lista de
   empresas ([#594](https://github.com/freecorps/freecorpsNFE/issues/594)).
5. Cancelamento e inutilização, no simulado e na homologação
   ([#595](https://github.com/freecorps/freecorpsNFE/issues/595)).

A fatia 2 não depende de nenhuma outra; a 3 depende da 2; a 4 depende da 3,
do emitente escolhido, do seu A1 e do seu credenciamento; a 5 depende da 3 e,
na parte de homologação, da 4.

## Consequências

- O site passa a ter um segundo fluxo de emissão, com tabelas, escopos e
  gates próprios. Correção no fluxo comum (operações, outbox, cofre) vale para
  os dois.
- Sem cálculo tributário, o integrador precisa mandar valores coerentes; a
  plataforma recusa o incoerente, mas não acha o imposto certo.
- Sem contingência, uma indisponibilidade do autorizador atrasa a nota em vez
  de emiti-la por outro canal.
- O PAA ([#12](https://github.com/freecorps/freecorpsNFE/issues/12)) segue em
  avaliação, com a proposta de adiar na
  [ADR 0017](0017-provedor-de-assinatura-e-autorizacao.md); esta entrega usa o
  A1 do cofre.
- As versões vigentes do MOC e das NTs 2025.002, 2026.004 (CNPJ alfanumérico)
  e 2026.007 (contribuintes exclusivos de IBS/CBS) não foram conferidas nesta
  decisão; a fatia 2 confere cada uma no portal da NF-e antes de começar, e
  divergência que mude o recorte volta a esta ADR como "Situação" datada.
