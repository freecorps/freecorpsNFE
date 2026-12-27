# @freecorps/fiscal-nfe

Parsing específico de NF-e 55 e, no subcaminho `/cte`, de CT-e 57 e CT-e OS
67, com normalização versionada e validação técnica offline em Node. Nenhuma API exige conta, variáveis do SaaS ou Convex.
O conector de distribuição DF-e (`distributionRequest`, `parseDistribution` e
`distribute`) recebe transporte e credencial do chamador; a fronteira está
descrita em `docs/plataforma/CAPTURE.md`, na documentação da plataforma. Ele
monta `distNSU` e `consNSU` com `nsu`, e `consChNFe` com `accessKey`, a chave
de 44 posições já sem espaços e em maiúsculas; chave que não passa em
`validateAccessKey` falha com `DISTRIBUTION_ACCESS_KEY_INVALID` antes do
envio. Passe o mesmo `mode` a `parseDistribution`: na resposta de
`consChNFe`, o `ultNSU` e o `maxNSU` não são cursor, e a chave de cada
envelope fica com o chamador: `envelopeAccessKey` a lê de resumos, NF-e
processadas e eventos e devolve `null` quando não consegue confirmá-la.

A entrada principal reexporta tudo da NF-e. Seis subcaminhos carregam menos:
`@freecorps/fiscal-nfe/distribution` traz só o conector de distribuição, com o
XML protegido e o XSD, sem `xml-crypto`, `pdf-lib` nem a normalização;
`@freecorps/fiscal-nfe/manifestation` traz a Ciência da Operação
([Ciência da Operação](#ciência-da-operação)); `@freecorps/fiscal-nfe/danfe`
traz o gerador de DANFE ([DANFE](#danfe)); `@freecorps/fiscal-nfe/issuance`
monta e assina a NF-e para emissão ([Emissão](#emissão));
`@freecorps/fiscal-nfe/cte` traz a
leitura do CT-e ([CT-e e CT-e OS](#ct-e-e-ct-e-os)); e
`@freecorps/fiscal-nfe/cte-distribution` traz só o conector da distribuição
DF-e do CT-e, com o seu XSD.

> [!WARNING]
> Este componente exige atenção reforçada nas próximas integrações. A revisão
> técnica e os testes cobrem as falhas conhecidas, mas combinações de
> XML fora do corpus e o uso na jornada completa ainda podem revelar erros.
> Priorize a investigação de parsing, identidade da chave e composição da
> situação fiscal se houver rejeição inesperada, lentidão ou estado divergente.
> Considere o componente ainda não validado para produção antes de ampliar o uso.

```js
import {
  parseNfeModel,
  normalizeNfe,
  processNfe,
  deriveFiscalSituation,
} from "@freecorps/fiscal-nfe";

const parsed = parseNfeModel(originalBytes, "imported-xml");
const normalized = normalizeNfe(parsed); // cria outro objeto; preserva parsed
const result = processNfe(originalBytes, { evaluatedAt: "2026-09-12T15:00:00Z" });
const situation = deriveFiscalSituation([result], "nfe-status/2");
```

O chamador conserva os bytes originais como fonte integral. A importação XML persiste
arquivo, hash, data de importação e metadados; a consulta de documentos expõe o DTO público.
`normalized` pode existir quando outra etapa falhou: use os resultados de cada
verificação. Não há um booleano que declare validade fiscal.

## Responsabilidade e migração

O pacote se chama `fiscal-nfe` porque schema, chave, tributos e eventos
pertencem à NF-e. Não é uma biblioteca XML genérica. O CT-e entra como
subcaminho próprio, com catálogo, chave e eventos dele, porque reaproveita a
leitura protegida do XML e a conferência da assinatura; nada do CT-e muda o
resultado da NF-e. `fiscal-core` contém somente CNPJ (também usado pelos contratos),
decimais exatos e tipos de resultados/versões compartilhados. Não antecipamos
um modelo universal, `br-documents` ou um pacote de fixtures sem consumidor.

O extrator antigo `parseNfe(string)`, com `MAX_XML_BYTES` e `FiscalXmlError`,
existe na 0.1.0 publicada e saiu do código-fonte; a próxima versão publicada
será minor, por ser mudança incompatível. Quem o usava passa os bytes originais
a `parseNfeModel` ou `processNfe`. O limite de tamanho fica em `LIMITS.bytes`
e vale para os bytes recebidos. Depois de conferir a assinatura, `processNfe`
relê o documento com a referência verificada no lugar de `infNFe`; essa
releitura pode passar do limite sem ser recusada. A recusa vem como
`NfeError`, com o código em `code`, ou em `checks.parsing` do resultado de
`processNfe`.

## Estruturas e etapas

| Entrada                   | Versão        | Modelo específico                                         |
| ------------------------- | ------------- | --------------------------------------------------------- |
| `NFe`, `nfeProc`          | 4.00, PL 010i | Nota, participantes, itens, tributos e protocolo separado |
| `resNFe`                  | 1.01          | Resumo, sem inventar itens ou assinatura                  |
| `evento`, `procEventoNFe` | 1.00, PL 010d | Pedido de evento e retorno separado                       |
| `resEvento`               | 1.01          | Resumo de evento                                          |

Eventos: cancelamento 110111, CC-e 110110, confirmação 210200, ciência 210210,
desconhecimento 210220 e operação não realizada 210240. Desde o `nfe-parser/5`,
também os eventos do fornecedor da Reforma Tributária (NT 2025.002 v1.40):
112110, 112120, 112130, 112140 e 112150, com o detalhe validado contra o XSD
oficial de cada um. Eles entram no histórico sem mudar a situação relatada, e
os campos próprios ficam no XML e em `unsupportedFields`. Desde o
`nfe-parser/7`, também a Vinculação Pagamento 110300 (NT 2026.006 v1.00), do
emitente, validada contra o `e110300_v1.00.xsd` do PL_010g e tratada do mesmo
modo: entra no histórico, não confirma pagamento e não muda a situação. O
cancelamento dela (110001) segue `unsupported`. Outros modelos,
versões ou eventos retornam `unsupported`. A decisão sobre cada pacote e evento
do portal está em `docs/plataforma/NFE-SCHEMAS.md`, na documentação da plataforma.

Desde `nfe-parser/2`, a identidade confere UF, mês, número positivo e tipo
de emissão na chave de todas as entradas, além de modelo, documento e dígito.
Em nota e resumo, AAMM também precisa corresponder a `dhEmi`. A data do evento
não é usada como data de emissão da nota. Erros de componentes retornam
`NFE_KEY_COMPONENT_INVALID`; divergência com a emissão retorna
`NFE_KEY_ISSUED_AT_MISMATCH`. Desde `nfe-parser/8`, um evento que só o
emitente registra (110111, 110110, 112110 a 112150 e 110300), sem retorno ou
registrado, e o `resEvento` desses tipos precisam ter como autor o emitente
da chave; outro CNPJ ou CPF retorna `NFE_EVENT_AUTHOR_NOT_ISSUER`
(`docs/plataforma/NFE-SCHEMAS.md`). A exceção é o 112110 com `tpAutor` 2, que
o destinatário registra desde a NT 2026.011, e o `resEvento` 112110, que traz
o CNPJ ou CPF do autor, mas não o `tpAutor` que diria em que papel ele agiu. A normalização continua em `nfe-normalizer/1`;
resultados históricos do parser anterior conservam sua versão e precisam
ser reprocessados a partir do XML para receber as novas verificações.

`parseNfeModel` preserva strings declaradas, NCM/CEST/CFOP, pedido/item do
pedido, quantidades e unidades comercial/tributável. Tributos conservam cada
grupo e campo em caminhos tipados, incluindo ICMS monofásico e IBS/CBS.
Campos não interpretados aparecem em `unsupportedFields`; o XML continua
sendo a representação completa. Endereços, transporte, cobrança e todas as
variações cadastrais não são prometidos como campos tipados nesta versão.

A extração de tributos conta irmãos uma vez por grupo, com custo linear
na quantidade de campos. O corpus cobre um grupo largo rejeitado pelo XSD,
e o teste do pacote exercita 20 mil irmãos dentro dos limites de entrada.

`normalizeNfe` copia o modelo, aplica `nfe-normalizer/1` e converte decimais
para `{ coefficient, scale, declared }`, sem arredondar nem recalcular imposto.
Valores monetários têm até 2 casas, quantidades até 4 e preço unitário até 10.
Os campos tributários usam a tabela por caminho/tipo gerada dos XSDs fixados,
inclusive alíquotas `adRem`; escalas excessivas são recusadas. Identificadores
continuam strings. O núcleo oferece arredondamento explícito para consumidores
que precisem dele; esta normalização não o aplica.

A NF-e traz `purpose` (`finNFe`, `tpNFCredito`, `tpNFDebito`) desde o
`nfe-parser/3`. O `nfe-parser/4` lê também os campos da NT 2026.008 em
`nt2026008`, na nota (`vProdLiqTot`) e em cada item (`vUnComLiq`, `vProdLiq`,
`vICMSPrevisto`), com as escalas da NT e `null` para campo ausente. O XSD
fixado valida esses elementos, e as coleções
genéricas representam `vProdLiqTot` e `vICMSPrevisto` como `decimal`. O
`nfe-parser/6` lê o grupo `gPgtoVinc` da NT 2026.006 em
`nt2026006.gPgtoVinc`: um item por `gPgto`, com `nPag`, `idTransacao`,
`tpMeioPgto`, `CNPJReceb` e `CNPJBasePSP` em texto, `null` sem o grupo e `[]`
para o grupo vazio que o XSD recusa. O parser confere os formatos exatos de
`TPgtoVinc` (`nPag` de 1 a 990, `idTransacao` em `TStringRTC` com 2 a 35
caracteres, códigos e CNPJs) e, como em `vProdLiqTot`, recusa o XML fora deles
com `XML_FIELD_INVALID`; reprocessar um original assim dá uma versão recusada,
que não substitui a publicada. Não confere as regras da NT; a repetição de
`nPag` ou `idTransacao` é recusada na etapa XSD. `tpMeioPgto` fica
só como código: um código fora da tabela do IT DFe 2026.001 v1.01 não é
recusado, e a descrição é derivada na projeção pública
(`@freecorps/contracts`), não aqui. Esses campos descritivos ficam fora de
`fiscalEvidenceIdentity`, para que reprocessar um original não mude o
fingerprint gravado por versões anteriores do parser. O `nfe-parser/10` lê
`cEAN` e `cEANTrib` de cada item em `gtin.commercial` e `gtin.tributary`, como
texto declarado: zeros à esquerda, `SEM GTIN` e o vazio que o XSD admite ficam
como estão, `null` é o elemento ausente, e um código fora do padrão do XSD é
mantido para a etapa XSD recusá-lo. O parser não confere o padrão nem consulta
o Cadastro Centralizado de GTIN; `gtin` também fica fora de
`fiscalEvidenceIdentity`.

O `nfe-parser/9` lê o grupo `pag` em `payment`: um item por `detPag`
(`indPag`, `tPag`, `xPag`, `vPag`, `dPag`, `CNPJPag`, `UFPag` e `card`), até
100, e o `vTroco`. `vPag` e `vTroco` são decimais exatos, normalizados com
escala 2; códigos, CNPJs e textos ficam como declarados, nos formatos do
XSD, e o XML fora deles é recusado com `XML_FIELD_INVALID`. Um XML sem o
grupo dá `detPag: []`, e o XSD o recusa. `payment` também fica fora de
`fiscalEvidenceIdentity`.

`processNfe` registra parsing, XSD, identidade, normalização, integridade da
assinatura, confiança da cadeia, validade temporal, consistência da evidência
fiscal e confiança da origem separadamente. Uma etapa não executada permanece
`not_checked`. Metadados incluem origem declarada, SHA-256 dos bytes, versão
do parser/normalizador, schema e hash do catálogo inteiro de XSDs; este último
fixa também os schemas de detalhe dos eventos. Erros retornam códigos estáveis,
sem XML ou mensagens internas do validador.

## Limites e assinatura

Aceita UTF-8 estrito, com BOM opcional, e namespaces por URI, inclusive prefixos.
Rejeita DTD, entidades declaradas, outras instruções de processamento e encoding
incompatível. Limites: 2 MiB, profundidade 64, 50.000 elementos e 990 itens.
A contagem de profundidade e elementos lê o texto uma vez, antes de qualquer
parser, e recusa como `XML_MALFORMED` comentário, CDATA, instrução de
processamento, tag ou valor de atributo sem fechamento. O texto de um
comentário ou CDATA não conta como declaração nem como instrução.
Schemas vêm exclusivamente do catálogo em memória; `schemaLocation` recebido
nunca determina download ou leitura de arquivo.

A assinatura deve referenciar o `Id` exato de `infNFe`/`infEvento`, único em todo
o documento. São recusadas assinaturas múltiplas, wrapping, referências externas
e transformações fora do perfil fixado. O modelo usado após a verificação vem
da referência autenticada pelo `xml-crypto`, não de uma busca independente.
O perfil dos XSDs usa RSA-SHA1, digest SHA1 e C14N com transformação enveloped;
outros perfis não são aceitos silenciosamente. O certificado deve ser RSA com
pelo menos 2048 bits. `referenceSha256` identifica o conteúdo autenticado.

O `xml-crypto` procura o elemento referenciado só pelo atributo `Id`, sem as
variantes `ID` e `id`: cada nome custa uma busca no documento inteiro. A
referência continua presa ao alvo: a URI deve ser `#` + o `Id` do alvo, o
`xml-crypto` recusa mais de um elemento com esse `Id` em qualquer namespace, o
nó verificado é conferido com o alvo, e o parsing já recusa o valor repetido em
qualquer grafia de id (`XML_DUPLICATE_ID`).

A verificação da assinatura ocupa cerca de 3/4 de `processNfe`. Medição numa
só máquina (AMD Ryzen 9 7950X3D, Node 22.23, Windows 11), com NF-e sintética
assinada pela chave do corpus, 3 rodadas de aquecimento e 20 medidas,
alternando a lista padrão e a restrita: numa NF-e de 990 itens (699 KB), a
mediana caiu de 1,29 s para 1,08 s na verificação e de 1,79 s para 1,58 s em
`processNfe` (#69). Outra máquina dá outros tempos absolutos.

Integridade não comprova cadeia ICP-Brasil, revogação, titularidade ou origem
do protocolo. `certificateTrust` e `originTrust` ficam `not_checked`.
`certificateTime` só é avaliado no instante explícito `evaluatedAt`; não usa
relógio oculto nem prova validade na data da emissão. Protocolos e retornos
fora da referência assinada são declarações preservadas, não autenticadas.

## Situação relatada pelos arquivos

`deriveFiscalSituation` recebe resultados e versão de regra, sem IO ou relógio.
Retorna `reportedStatus`, `basis: "preserved-claims"`,
`assurance: "unverified-origin"` e `liveConsultation: false`. Não há campo
`status` que possa ser confundido com consulta atual à SEFAZ.

Ausência de evidência dá `unknown`. Parsing/assinatura válidos sem protocolo
não autorizam. Protocolo 100/150 relata autorização; 110/301/302/303 relatam
denegação. Resumo usa sua situação declarada. Cancelamento aceito 135/155
prevalece sobre autorização; ciência, CC-e e manifestações não mudam esse
estado. Resposta 136 sem vínculo e rejeição/duplicidade não apagam aceitação.
Esses eventos excluídos também não contribuem identidade, autor, instante ou
outras declarações para conflitos. O mesmo vale para a nota cujo protocolo não
autoriza nem denega (#1381): a nota reenviada depois da rejeição usa a mesma
chave e pode ter outro conteúdo. A correção conserva `nfe-status/1`, conforme
essa regra já especificada; resultados persistidos não são reescritos, e os
recibos históricos continuam reproduzíveis pelo SHA que os produziu.

`nfe-status/2` (#395) muda um comportamento especificado, por isso é outra
versão; `nfe-status/1` continua aceita por `deriveFiscalSituation`. Na versão 2,
uma interpretação aceita por um catálogo de schemas mais novo substitui outra,
dos mesmos bytes, que um catálogo mais antigo recusou só no XSD.
`replacedInterpretations` confere isso pelo fingerprint exato que o catálogo
antigo teria produzido. A ordem dos catálogos é `SCHEMA_CATALOGS`, pelo
`catalogSha256` gravado em cada interpretação. Ao incorporar um pacote, acrescente
o catálogo novo ao fim da lista, com os campos que ele passou a tipar como
decimal; um teste exige que o catálogo em uso seja o último.

A regressão usa XMLs assinados sintéticos com respostas 573 e 136, autor/data
divergentes e outra chave/ambiente. Confere as seis ordens de chegada,
duplicatas e um controle aceito que continua produzindo conflito.
`node scripts/fiscal/prove-excluded-events.mjs`, após `bun run packages:build`, compara a
função de situação anterior à correção com a atual usando o mesmo parser.
O runner precisa do histórico Git do commit `2947b9c`; não é uma reprodução
integral da release antiga. O CI normal executa o mesmo contrato sobre a função
atual no pacote e no consumidor instalado, sem depender desse histórico.

Duplicatas exatas não alteram resultado. A ordem de chegada é irrelevante.
Chaves, ambientes, protocolos, conteúdo imutável ou processamento incompatíveis
produzem `conflict` com códigos estáveis. Respostas diferentes ao mesmo pedido
de evento são observações separadas; a identidade do pedido vem do conteúdo
assinado. Evidências descartadas e seus motivos permanecem no resultado.
Um XML importado pode mentir nos trechos não assinados: esta API relata a
declaração e mantém sua origem não verificada. A consulta de documentos deve conservar essa
distinção ao apresentar o documento.

## Ciência da Operação

`@freecorps/fiscal-nfe/manifestation` monta e lê o evento Ciência da Operação
(`210210`) do `NFeRecepcaoEvento4` do Ambiente Nacional, no leiaute da
manifestação do destinatário 1.01. São funções puras: o instante do pedido, o
`idLote`, a chave e o certificado vêm do chamador, e o transporte mTLS fica fora
do pacote. Só a ciência: o pacote não monta Confirmação, Desconhecimento nem
Operação não Realizada, e `nSeqEvento` é sempre 1
([ADR 0007, emenda de 10/12/2026](../../docs/adr/0007-captura-fiscal-no-site.md#emenda-de-10122026-ciência-da-operação-pelo-console-14)).

```js
import {
  buildAwarenessEvent,
  signAwarenessEvent,
  awarenessRequest,
  parseAwarenessResponse,
  awarenessEventProc,
} from "@freecorps/fiscal-nfe/manifestation";

const event = buildAwarenessEvent({ accessKey, cnpj, environment: "production", at: new Date() });
const signed = signAwarenessEvent(event, { privateKeyPem, certificatePem });
const request = awarenessRequest({ signedEvent: signed, environment: "production", batchId: "1" });
const answer = parseAwarenessResponse(responseBytes, {
  environment: "production",
  accessKey,
  batchId: "1",
});
const proc =
  answer.outcome === "registered" && answer.retEvento
    ? awarenessEventProc(signed, answer.retEvento)
    : null;
```

- `buildAwarenessEvent` confere a chave (`validateAccessKey`, modelo 55) e o
  CNPJ da empresa destinatária e monta o `evento` com `cOrgao` 91, o `Id`
  `ID210210<chave>01` e `dhEvento` no fuso de Brasília (`-03:00`).
- `signAwarenessEvent` assina o `infEvento` com RSA-SHA1 e C14N e confere a
  própria assinatura antes de devolvê-la; a falha não carrega material de
  chave. `certificatePem` é só o certificado folha do A1: com a cadeia junto,
  a assinatura não confere e falha com `MANIFESTATION_SIGNATURE_NOT_VERIFIED`.
- `awarenessRequest` devolve `url`, `headers` e `body` em SOAP 1.2, com o
  `envEvento` validado no XSD da manifestação e no do `detEvento` da ciência.
  Recusa, com `MANIFESTATION_EVENT_INVALID`, evento que não seja a ciência
  assinada (outro tipo, outro `nSeqEvento`, sem assinatura ou alterado depois
  de assinado), e evento de outro ambiente.
- `parseAwarenessResponse` lê o `retEnvEvento`, com ou sem SOAP, e confere
  que o `idLote` é o do pedido: `135` e `136`
  são `registered`, com chave e protocolo; `573` (duplicidade de evento), com a
  chave, é `already-registered`; outro código do evento é `rejected`. Lote
  diferente de `128` (`108`/`109` serviço paralisado, `656` consumo indevido,
  `215` schema) é `not-processed`: nada foi registrado por aquele envio, e
  reenviar o mesmo evento não duplica efeito; quando reenviar é decisão do
  chamador, pelo `batchStatus`. Resposta malformada, fora do XSD, de outro
  lote, de outra chave ou de outro evento falha com `MANIFESTATION_RESPONSE_INVALID`, e de
  outro ambiente com `MANIFESTATION_ENVIRONMENT_MISMATCH`, sem ecoar o XML.
  Para o chamador, essa falha é resultado incerto, como um timeout: guarde os
  bytes da resposta antes de lê-la.
- `awarenessEventProc` junta o evento assinado e o retorno `135` ou `136`
  desta ciência (mesma chave, ambiente, tipo e `nSeqEvento`, com protocolo)
  num `procEventoNFe` válido no XSD, que `processNfe` lê como qualquer evento
  importado. Qualquer outra combinação falha com `MANIFESTATION_PROC_INVALID`.

Limites: o XSD da manifestação 1.01 só aceita CNPJ e chave numéricos, então
uma empresa de CNPJ alfanumérico falha com `MANIFESTATION_SCHEMA_INVALID`
antes de qualquer envio. Os endereços em `AWARENESS_ENDPOINTS` e o SOAP 1.2 vêm
da lista de web services do portal da NF-e; nenhum envio real foi feito com
eles, o que fica para a prova da #591.

## Emissão

`@freecorps/fiscal-nfe/issuance` transforma um pedido de venda interna
(CFOP 5102, destinatário contribuinte por CNPJ, emitente no CRT 3 ou no CRT 1) no `NFe`
4.00 assinado, no recorte da
[ADR 0016](../../docs/adr/0016-primeira-emissao-nfe-55.md). São funções puras:
a numeração, o instante e o certificado vêm do chamador, e nada vai à rede.

```js
import { checkNfeRequest, newNumericCode, prepareNfe } from "@freecorps/fiscal-nfe/issuance";

checkNfeRequest(request); // antes de reservar número; lança NfeError com code e field
const prepared = prepareNfe(
  request,
  {
    environment: "homologation",
    series: "1",
    number: "123",
    numericCode: newNumericCode("123"),
    issuedAt: new Date().toISOString(),
    software: "meu-emissor 1.0",
  },
  { privateKeyPem, certificatePem },
);
// prepared.xml, prepared.accessKey, prepared.digest
```

O pedido traz os valores e os totais; a conferência recusa o incoerente e não
calcula nada. `prepareNfe` só devolve o XML que passou no XSD, na identidade
da chave, na assinatura e na normalização da importação. Grupos aceitos,
regras de coerência e versões conferidas do MOC e das NTs estão em
[NFE-ISSUANCE.md](../../docs/plataforma/NFE-ISSUANCE.md). Nenhuma nota montada
aqui foi enviada ao fisco.

## DANFE

`@freecorps/fiscal-nfe/danfe` gera o DANFE A4 retrato de NF-e 55 em PDF a
partir do XML original, com `pdf-lib`. É um subpath separado para que o
parsing não carregue a biblioteca de PDF:

```js
import { DANFE_GENERATOR_VERSION, renderDanfe } from "@freecorps/fiscal-nfe/danfe";

const pdf = await renderDanfe(xml, { events: [procEventoNFe], origin, logo });
```

`logo` é opcional: PNG ou JPEG da logomarca do emitente. Para guardar uma logo
e usá-la depois, confira antes com `checkDanfeLogo`, que também recusa o arquivo
cortado (`DANFE_LOGO_INCOMPLETE`); `renderDanfe` não faz essa conferência.

A situação impressa vem de `processNfe` e `deriveFiscalSituation`, as mesmas
da importação: sem assinatura XML válida e protocolo completo da mesma chave e
ambiente, o PDF sai com "SEM VALOR FISCAL". Denegação, cancelamento, conflito e
homologação também são marcados. Leiaute, marcas, limites e
fontes estão em `docs/plataforma/DANFE.md`, na documentação da plataforma.

## CT-e e CT-e OS

`@freecorps/fiscal-nfe/cte` lê CT-e modelo 57 e CT-e OS modelo 67 do leiaute
4.00 (`CTe`, `cteProc`, `CTeOS`, `cteOSProc`) e os eventos de cancelamento
110111, carta de correção 110110, prestação em desacordo 610110 e o
cancelamento dela 610111 (`eventoCTe`, `procEventoCTe`).

```js
import { processCte, parseCteModel, normalizeCte } from "@freecorps/fiscal-nfe/cte";

const result = processCte(originalBytes, { evaluatedAt: "2026-09-12T15:00:00Z" });
// result.checks: as mesmas etapas de processNfe; result.normalized.document.kind:
// "transport" (CT-e e CT-e OS, com `model`) ou "event".
```

O payload traz participantes, tomador, valores da prestação, impostos com
caminho (`taxes`), o resumo de IBS/CBS (`ibsCbs`, `documentTotal`) e as
chaves de NF-e transportadas, com cada decimal como `ExactDecimal`. O catálogo
de XSDs é separado do da NF-e (`schemas/cte/manifest.json`). Esquemas
fixados, campos lidos, recusas e limites estão em
`docs/plataforma/CTE-SCHEMAS.md`. A situação fiscal do CT-e e o DACTE ainda
não existem.

`@freecorps/fiscal-nfe/cte-distribution` é o conector da distribuição DF-e
de interesse dos atores do CT-e (NT 2015.002), no molde do de NF-e: monta o
pedido (`distNSU` ou `consNSU`, com `cUFAutor`), interpreta a resposta e
executa `distributeCte` com transporte e credencial injetados. Tem catálogo
próprio (`schemas/cte-distribution/manifest.json`) e não carrega o leiaute
do CT-e.

```js
import { distributeCte } from "@freecorps/fiscal-nfe/cte-distribution";

const { status, lastNsu, maxNsu, envelopes } = await distributeCte({
  cnpj: "00000000000191",
  uf: "35",
  environment: "sandbox",
  nsu: "0",
  credential,
  transport,
});
```

## Corpus, XSDs e provas

O corpus compartilhado está em `tests/fixtures/nfe/4.00`, com origem, hashes,
versões e esperado por etapa em `manifest.json`. Dados e certificado são
sintéticos; a chave privada versionada só reproduz assinaturas de teste e não
é credencial de integração. Pacote, contratos e backend usam esse corpus.

`bun run xml:oracle` é o oráculo de equivalência de `processNfe`: roda esse
corpus e notas geradas a partir dele (de 1 a 991 itens, BOM, texto misto,
namespaces e IDs repetidos) com os mesmos bytes, fonte e `evaluatedAt`. A
referência é conferida contra `tests/fixtures/nfe/oracle/expectations.json`;
`--candidate <módulo>` compara, campo a campo, outro `processNfe` com a
referência. O manifesto só fixa status e código por etapa; o oráculo pega
também a divergência que não muda nenhum deles, como a escala de um decimal no
modelo. O relatório não imprime XML nem valor de campo. Mudou o resultado de
propósito: `--update` regrava as expectativas, e o diff delas vai revisado na
PR. `--candidate mutant:xsd-event-detail` e `mutant:decimal-scale` mostram as
duas divergências que ele precisa acusar. O tempo se mede com
`bun run bench:import`, até a conclusão da importação, pelos critérios de
[evidence/924](../../docs/v1.0/evidence/924/README.md).

`schemas/manifest.json` registra arquivos oficiais, URLs, hashes e conversões
de encoding dos XSDs antigos. `scripts/fiscal/sync-nfe-schemas.py --download` recusa
archives diferentes dos hashes revisados. Os bytes originais permanecem
intactos; o catálogo runtime converte somente encoding para UTF-8. Dois
entrypoints (`nfeProc` e `evento`) são wrappers locais dos tipos oficiais;
o schema de assinatura ausente no ZIP de distribuição vem do PL 010i. Do
PL 010i, o script copia para `nfe-4.00-010i` a pasta `NFe/`, o
`Evento/e112110_v1.00.xsd` e o `tiposBasico_v1.03.xsd` que ele inclui; do PL 010g,
para `nfe-4.00-010g`, só o `e110300_v1.00.xsd` e o `tiposBasico_v1.03.xsd` que
ele inclui.
O envelope de eventos vem da pasta `Evento/` do PL 010d_v1.03, e o arquivo
`e112120_v1.00 .xsd` do pacote RTC, publicado com um espaço no nome, é gravado
sem ele. O levantamento do portal (26/12/2026) fica em
`schemas/portal-survey.json`; `bun run xml:portal` aponta pacote novo,
retirado ou com outro hash (procedimento em `docs/plataforma/NFE-SCHEMAS.md`).

Os XSDs históricos contêm peculiaridades do material publicado. O `TChNFe`
do pacote de cancelamento aceita vírgula em um ramo de UF, mas esse tipo não
é usado para a chave no fluxo do pacote: o envelope usa o XSD de eventos
alfanumérico, seguido pela verificação independente de identidade. Um teste
de regressão confere a rejeição nas duas etapas. O `TDec_0302a04Opc` do XSD
de eventos permite zero apesar do comentário descritivo; o envelope de evento
não usa esse tipo. Preservamos o contrato publicado e seus bytes. Aprovação
no XSD não representa aprovação de regras fiscais de negócio.

O código próprio usa a Licença de Código Disponível Freecorps 1.0. Os ZIPs oficiais não declaram licença explícita,
e acesso público não foi tratado como permissão de redistribuição. O artefato
composto usa `SEE LICENSE IN LICENSING.md` e foi publicado no npm pela decisão de
20/10/2026 sobre os XSDs e pelo aceite de 01/11/2026.
Confira [LICENSING.md](LICENSING.md), inclusive para os XSDs embutidos no JSON.

Na raiz: `bun run packages:build`, `bun run ci:boundaries`, `bun run xml:test`,
`bun run xml:prove` e `bun run xml:runtime local` com a worktree em execução.
A prova independente empacota os dois módulos, instala fora do monorepo com
scripts de instalação desativados, remove variáveis do SaaS e verifica o JSON
inteiro. A prova hospedada exige deployment dev isolado e chave explícita.
Recibos sanitizados ficam em `.ci-results/nfe`.
