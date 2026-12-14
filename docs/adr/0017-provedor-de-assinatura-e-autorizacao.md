# Provedor de Assinatura e Autorização (PAA)

Data: 10/12/2026 · Status: **Proposta** na
[#12](https://github.com/freecorps/freecorpsNFE/issues/12), aguardando o aceite
do dono do projeto.

Esta ADR registra a avaliação do PAA da NF-e e decide adiar a adoção. Ela não
habilita emissão nem muda contrato: o recorte da emissão NF-e 55 está na
[ADR 0016](0016-primeira-emissao-nfe-55.md), da
[#11](https://github.com/freecorps/freecorpsNFE/issues/11).

## Contexto

O PAA é um intermediário que gera, assina e transmite a NF-e em nome do
contribuinte, que não precisa de certificado ICP-Brasil próprio. As fontes,
conferidas em 10/12/2026:

- [NT 2026.001 v1.02b](https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=AlgHfV6gpAU%3D)
  (julho de 2026), seções 1 a 11;
- [Ajuste SINIEF 9/22](https://www.confaz.fazenda.gov.br/legislacao/ajustes/2022/AJ009_22),
  texto consolidado com os Ajustes 45/22, 55/22, 47/23, 46/25 e 21/26;
- [Plataforma de Emissão Simplificada (PES) da SVRS](https://dfe-portal.svrs.rs.gov.br/PES),
  que lista o MOPAA v1.02 e o manual de credenciamento.

### O fluxo da NT

1. O emitente, identificado pelo gov.br, pede no portal da SVRS o vínculo com
   um PAA homologado. O portal consulta o CCC; emitente sem habilitação para
   NF-e é mandado à SEFAZ da sua UF (NT, seção 4).
2. O vínculo gera um par RSA de 1024 bits próprio daquela relação e atribui
   uma série: 970–979 para emitente CPF, 980–989 para emitente CNPJ, numeração
   controlada pelo PAA (seções 2, 3 e 5). O PAA obtém o par de chaves no portal
   ou por web service.
3. O PAA monta o XML com `procEmi=4` e o grupo `infPAA`: `CNPJPAA` e
   `PAASignature`, com o `SignatureValue` (RSA SHA1 sobre o `Id` do DF-e, com a
   chave privada do vínculo) e a chave pública em `RSAKeyValue`. O
   `ds:Signature` do documento é do certificado ICP-Brasil **do PAA**, não do
   emitente (seções 1.1 e 3).
4. O PAA transmite à SVRS, um documento por lote, e guarda o protocolo
   (regras GAP03a-5 e B26-22). Cancelamento, cancelamento por substituição e
   CC-e também levam `infPAA`; inutilização e EPEC na faixa do PAA são
   recusados (seções 9 e 10).
5. O emitente, o PAA ou o fisco encerram o vínculo a qualquer tempo, com
   efeito imediato (seção 3).

A SVRS confere o cadastro do PAA, o vínculo ativo, a série, a chave pública
vigente, a assinatura RSA e o CNPJ-base do certificado (regras ZG02-10 a
ZG04-10). O modelo 65 e o contribuinte do regime normal são recusados, salvo o
produtor rural (B07-10 e C21-20, rejeição 1178).

### Quem pode ser PAA e para quem

O Ajuste SINIEF 9/22, na redação vigente desde 01/09/2026:

- **Habilitação** (cláusula segunda, caput e §§ 1º-A a 2º): pessoa jurídica
  que exerça "representação de categoria ou de intermediação de operações ou
  prestações por meio de plataforma digital", apta a usar ICP-Brasil e
  pré-cadastrada no portal; aprovação da COTEPE/ICMS publicada no DOU.
- **Gratuidade** (cláusula segunda, caput): o serviço de PAA é prestado "de
  forma gratuita".
- **Público** (cláusula primeira): pessoa física, MEI, TAC, produtor primário
  e optante pelo Simples; MEI e Simples só nas operações feitas por
  intermediadores de serviços e de comércio eletrônico. A UF pode limitar ou
  vedar o uso (§ 3º da cláusula segunda).
- **Responsabilidade** (cláusula quarta): o emitente continua responsável pelo
  conteúdo e pelas obrigações; o PAA responde pela segurança da assinatura e
  pode perder a habilitação por fraude ou vulnerabilidade (cláusulas quinta-A
  e sexta-A).
- **Ferramenta** (NT, seção 1): o emitente usa a ferramenta de emissão
  fornecida pelo PAA.

## Decisão

### 1. A Freecorps não pede habilitação como PAA

Três condições do Ajuste não se encaixam no produto:

- A Freecorps não representa categoria nem intermedeia operações por
  plataforma digital: entrega infraestrutura fiscal a software de terceiros.
  O § 1º-A, II, não a alcança.
- O serviço de PAA tem de ser gratuito, e a plataforma vende planos pagos
  ([BILLING.md](../plataforma/BILLING.md)).
- O público do PAA (pessoa física, MEI, TAC, produtor, Simples em
  marketplace) não é o da plataforma: empresas administradas por um software
  integrador, em geral com certificado A1 e várias no regime normal, que a
  SVRS recusa por PAA.

### 2. A plataforma não contrata um PAA para emitir em nome das empresas

O PAA fornece a ferramenta de emissão ao emitente e controla a série do
vínculo; a NT não prevê um sistema intermediário entre os dois, e não há
lista pública de PAAs homologados nem API comercial para integração. Pôr a
plataforma atrás de um PAA trocaria o certificado da empresa por um segundo
intermediário fora do servidor da plataforma, sem os gates de ambiente e a
idempotência que ela garante.

### 3. A emissão NF-e 55 segue com o certificado A1 da empresa

A [ADR 0016](0016-primeira-emissao-nfe-55.md), da
[#11](https://github.com/freecorps/freecorpsNFE/issues/11), parte do A1 no
cofre ([ADR 0003](0003-cofre-de-certificados-da-plataforma.md)), como a
emissão NFS-e. A comparação que sustenta a escolha:

| Critério                | A1 da empresa                                                   | PAA                                                                     |
| ----------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Consentimento           | O membro autorizado envia o A1 e libera a emissão no console    | Vínculo no portal da SVRS, com gov.br                                   |
| Revogação               | A empresa retira o A1 ou a liberação; a AC revoga o certificado | Emitente, PAA ou fisco encerram o vínculo, com efeito imediato          |
| Custódia                | Um segredo por empresa, cifrado no cofre                        | O PAA guarda a chave RSA de cada vínculo e um certificado ICP próprio   |
| Isolamento              | Um certificado comprometido afeta uma empresa                   | O certificado do PAA assina por todos os emitentes vinculados           |
| Expiração e recuperação | Validade anual; a empresa envia outro A1                        | Chave por vigência; novo vínculo gera novo par                          |
| Alcance                 | Autorizador da UF, modelos 55 e 65, qualquer regime             | Só SVRS, modelo 55, regime normal só para produtor rural, série 970–989 |
| Custo                   | A empresa compra o A1                                           | Gratuito para o emitente; o PAA arca com tudo                           |

### 4. A importação aceita NF-e emitida por PAA, sem conferir o `infPAA`

O XSD do PL_010g traz `infPAA` na NF-e e no evento, e a assinatura conferida
pela importação é a do `ds:Signature`, sem exigir que o certificado seja do
emitente. Uma nota e um cancelamento emitidos por PAA passam por XSD,
identidade e assinatura (prova: `packages/fiscal-nfe/paa.test.ts` › "importa
a nota com XSD, identidade e a assinatura do certificado do PAA" e "importa o
cancelamento com infPAA, autor emitente e assinatura do PAA").

A importação não confere a assinatura RSA do `infPAA` nem o vínculo (prova:
`packages/fiscal-nfe/paa.test.ts` › "não prova a cadeia do PAA: uma
assinatura RSA sobre outro Id passa igual"). Conferir a RSA contra a chave
pública do próprio XML provaria só coerência interna: o cadastro de chaves e
vínculos é da SVRS e não é público. A evidência da cadeia continua sendo o
protocolo de autorização, e a assinatura íntegra do documento não é
apresentada como assinatura do emitente. O grupo fica no XML original e
aparece em `unsupportedFields`, sem campo no contrato.

## Consequências

- Nenhuma implementação nasce desta avaliação. Prova de conceito de emissão
  por PAA não cabe, porque a plataforma não seria PAA nem cliente de um.
- Expor `procEmi` ou o CNPJ do PAA no documento normalizado é mudança aditiva
  de contrato e só entra com demanda de integrador.
- Revisar esta ADR se mudar o Ajuste SINIEF 9/22 (habilitação, gratuidade ou
  público), se o PAA passar a outros autorizadores ou ao modelo 65, ou se a
  Freecorps passar a operar como intermediador de operações.
- Ficaram sem confirmação: se o PAA já opera em produção na SVRS (o cronograma
  da NT marca 05/10/2026 e o MOPAA fala em setembro de 2026, sem aviso de
  início na PES até 10/12/2026), quais PAAs estão homologados e se emitentes
  de UFs com autorizador próprio podem usar o PAA, já que a NT exige a SVRS
  como autorizadora (B26-24 e ZG01-10).
