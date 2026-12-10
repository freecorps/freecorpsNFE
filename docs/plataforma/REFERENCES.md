# Municípios, NCM, CFOP e tabelas do IBS/CBS

A gestão de referências fiscais entrega consultas auxiliares em `platform/convex` e no console em
`/app/:organizationSlug/references`. Não calcula tributos, certifica regularidade
ou modifica os códigos declarados nos documentos importados. Consulta CNPJ
tem contrato próprio em [REGISTRY.md](REGISTRY.md).

## Fontes e cobertura

| Dataset     | Origem e formato                                                                                                                                                                                                          | Cobertura e condições                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Municípios  | [API de localidades IBGE](https://servicodados.ibge.gov.br/api/docs/localidades), JSON de municípios                                                                                                                      | Snapshot coletado, código de sete dígitos e UF. Sem versão oficial ou datas individuais de vigência no retorno.                                                                                                                                   |
| NCM         | [Download oficial Receita Federal](https://www.gov.br/receitafederal/pt-br/assuntos/aduana-e-comercio-exterior/classificacao-fiscal-de-mercadorias/download-ncm-nomenclatura-comum-do-mercosul), JSON do Siscomex Classif | Tabela vigente na coleta. Somente códigos completos de oito dígitos; capítulos e posições são excluídos. Conserva as datas de início/fim, sem NESH ou alíquotas.                                                                                  |
| CFOP        | [Portal Nacional da NF-e](https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=%2FNJarYc9nus%3D), planilha XLSX da IT 2023.002                                                                           | Tabela vigente na publicação, com código de quatro dígitos, título, nota explicativa, início/fim de vigência e os indicadores da IT, inclusive `indExcIBSCBS`. Códigos extintos antes da publicação não aparecem.                                 |
| CST IBS/CBS | Portal Nacional da NF-e, aba "CST" da planilha de cClassTrib da IT 2025.002                                                                                                                                               | Código de três dígitos, descrição e os oito indicadores de grupo da aba. A aba não traz vigência.                                                                                                                                                 |
| cClassTrib  | Portal Nacional da NF-e, aba "cClass" da mesma planilha                                                                                                                                                                   | Código de seis dígitos, CST a que pertence, nome, descrição, artigo da LC 214/2025 e link, tipo de alíquota, `pRedIBS`/`pRedCBS`, `tpRBSN`, `tpDoacao`, anexo, indicadores de grupo e de documento, início/fim de vigência e data de atualização. |
| cCredPres   | Portal Nacional da NF-e, planilha de cCredPres da IT 2025.002                                                                                                                                                             | Código de dois dígitos, descrição, vigência e alíquota separadas para CBS e IBS, `pRedTransicaoIBS`, classificação referenciada e indicadores.                                                                                                    |

O coletor grava os bytes originais, o manifesto e os registros normalizados em
`.reference-data/`, ignorado pelo Git. SHA-256 da fonte identifica os bytes;
SHA-256 do conteúdo identifica os campos normalizados em ordem de código.
O backend verifica o segundo hash antes de escrever. A procedência do primeiro
é responsabilidade do coletor/operador, não uma assinatura digital da fonte.

O manifesto separa `sourceVersion`, `retrievedAt`, `asOf`, `coverage`, hashes,
contagem e condições de uso. A versão local combina data e hash do conteúdo.
A [pesquisa de 21/10/2026](../licenses/DATA-SOURCES.md) define o fundamento
legal de reuso dos campos cadastrais e normativos e os textos de atribuição.
Não foi identificada uma licença nominal específica das APIs; a conclusão
não depende de estender a licença de um portal ao arquivo vinculado.
O coletor e os manifestos existentes continuam com `review-required`,
atribuição e URL de referência. Seus payloads ficam fora do repositório e
dos pacotes. Uma futura distribuição exige conferir o artefato selecionado
e incorporar os avisos conforme [LICENSING.md](../../LICENSING.md).

Municípios e NCM não têm colunas além de código, descrição e vigência, e seus
hashes de conteúdo não mudaram. As demais tabelas guardam as colunas da fonte
em `details`, com `kind` igual ao dataset. A importação recusa a tabela sem
`details`, `details` de outro `kind`, `details` em municípios ou NCM e valor
fora do domínio declarado abaixo. A planilha não declara o significado de cada
indicador além do nome da coluna; a plataforma repete nomes e valores sem
interpretá-los.

- **CFOP:** a nota explicativa (ou `null`) e os indicadores `indNFe`,
  `indComunica`, `indTransp`, `indDevol`, `indRetor`, `indAnula`, `indRemes`,
  `indComb` e `indExcIBSCBS` (0 ou 1; `indComb` também 2).
- **CST do IBS e da CBS:** `ind_gIBSCBS`, `ind_gIBSCBSMono`, `ind_gRed`,
  `ind_gDif`, `ind_gTransfCred`, `ind_gCredPresIBSZFM` (na planilha, `ind_
  gCredPresIBSZFM`), `ind_gAjusteCompet` e `ind_RedutorBC`, 0 ou 1.
- **cClassTrib:** `cst`, `note` (descrição), `legalBasis` (coluna "LC 214/25")
  e `link`, `rateType` ("Tipo de Alíquota"), `pRedIBS` e `pRedCBS`, os grupos
  `ind_gTribRegular` a `ind_gEstornoCred`, `tpRBSN` e `tpDoacao` (um dígito),
  `annex`, `updatedOn` ("DataAtualização") e os indicadores de documento
  `indNFeABI` a `indDUIMP` (a coluna "indNFSe Via" vira `indNFSeVia`). As
  transcrições da lei e dos regulamentos ficam na fonte.
- **cCredPres:** `apropriaViaNF` e `apropriaViaEvento`, `indDeduzCredPres`,
  `ind_gCBSCredPres` e `ind_gIBSCredPres` (`null` quando a célula está vazia),
  `aliquotaCBS`/`aliquotaIBS` (o tipo, como "Alíquota fixa"),
  `pAliqCredPresCBS`/`pAliqCredPresIBS` quando a planilha dá um número,
  `pAliqCredPresCBSText`/`pAliqCredPresIBSText` quando dá uma regra ou fórmula
  ("pAliqEfet \* 50%", os percentuais por ano), `pRedTransicaoIBS`,
  `cClassTribNota` (um código ou uma frase como "Com incidência de CBS",
  como escrito), as datas `dIniVigCBS` a `dFimVigIBS` e `indDecPag`, `indNFe`,
  `indNFCe`, `indCTe` e `indNFSe`. A alíquota de cada tributo é percentual ou
  texto, nunca os dois. O início de vigência da linha é o primeiro dos dois
  tributos; o fim só existe quando os dois terminaram. A importação confere
  essa regra.

Percentual é texto decimal exato e canônico de 0 a 100, com até seis casas e
sem zero à esquerda: `"60"` é 60%; `"05"` é recusado. A célula numérica é lida como o Excel a exibe, com 15 algarismos
significativos (o binário `7.0000000000000007E-2` vira `0.07`), por conversão
de texto e `@freecorps/fiscal-core`, nunca por `float`. No cCredPres a célula
vem formatada como %, e o coletor multiplica por 100; número sem o formato %
falha, porque 7 poderia ser 7% ou 700%. Percentual fora do formato, código
duplicado e vigência invertida, inclusive a de CBS ou IBS do cCredPres,
recusam a importação inteira.

**Relação CST e cClassTrib.** A IT declara o CST de cada classificação. O
cClassTrib importado tem `manifest.parent`, com o dataset `cst-ibs-cbs` e a
versão do CST da mesma coleta; nenhuma outra tabela tem `parent`. A importação
recusa o cClassTrib quando essa versão do CST não existe, não está completa ou
veio de outros bytes de fonte (`REFERENCE_PARENT_UNAVAILABLE`), quando uma
linha cita um CST ausente dela (`REFERENCE_RELATION_MISSING`) e quando o
código não começa pelo CST. A checagem da relação acontece antes de a
candidata existir, então a versão recusada não deixa linhas para trás. Esse prefixo responde a consulta das
classificações de um CST pelo índice de código. A classificação
referenciada pelo cCredPres vem de outra planilha e fica como texto, sem
relação validada.

Publique o CST antes do cClassTrib: a publicação do cClassTrib exige que a
versão do CST em `parent` já tenha sido publicada (`REFERENCE_PARENT_UNPUBLISHED`).
Cada tabela tem seu ponteiro ativo, e o rollback de uma não move a outra. Para
voltar a uma coleta anterior, faça o rollback das duas; enquanto isso, o
`parent` do cClassTrib ativo continua legível pelo `version` do CST.

Nenhuma dessas tabelas escolhe o código de uma operação nem define o
enquadramento tributário: ajudam a ler o código declarado num documento, com a
versão e a fonte que o descrevem. Cálculo, regime e orientação fiscal ficam
fora. A emissão NFS-e com IBS/CBS também continua fora desta entrega.

Como no NCM, todas declaram `coverage: "snapshot"`: em outra data que não a
da coleta, um código presente responde `validity_unknown`, embora a linha
mostre o início de vigência da planilha. Para ler um documento antigo pelo que
valia na época, consulte com `version` a versão publicada então; uma coleta
nova não a reescreve.

O portal publica cada versão da planilha com um `conteudo` próprio. O coletor
fixa o link da versão examinada e confere o nome do arquivo: `IT 2023.002
vX.YY` no CFOP e `IT 2025.002 vX.YY` com "cClassTrib" ou "cCredPres" nas
tabelas do IBS/CBS, que vira `sourceVersion`; outra IT, outra tabela ou outro
formato falham. As colunas se acham pelo cabeçalho, sem espaços; coluna
renomeada ou ausente falha. Nova versão pede atualizar o link em
`scripts/fiscal/fetch-references.ts` a partir da lista de documentos diversos
do portal. Uma planilha de cClassTrib gera dois arquivos, `cst-ibs-cbs.json` e
`cclasstrib.json`; importe e publique o CST antes.

As fixtures em `tests/fixtures/references/1.0` são inventadas, publicáveis para
testes e identificadas como `synthetic`. Seu manifesto tem hashes e resultados
esperados, seguindo a organização por versão/cenário da validação XML. Os testes e a
jornada nativa usam esse mesmo corpus, sem copiar dados restritos para fixtures.

## Publicação e recuperação

`referenceVersions` guarda manifesto e estado; `referenceEntries` guarda linhas
imutáveis por versão; `referenceActive` seleciona a versão visível; `referenceAudit`
preserva cada troca e seu motivo. O arquivo normalizado fica no storage privado.

1. O operador obtém uma URL de upload por `referenceImport:uploadUrl`, interna.
2. `referenceLoad:stage` lê o blob, limita a 8 MB e 30 mil linhas, confere
   formato, datas, códigos, ordem, duplicidades, contagem e hash. Só depois cria
   a candidata e grava lotes de até 100 linhas.
3. A candidata só fica `ready` ao completar a contagem esperada. Nenhum leitor
   externo recebe candidatas ou versões prontas ainda não publicadas.
4. `referenceImport:publish` troca o ponteiro em uma mutation, exigindo a
   geração esperada. Duas publicações concorrentes da mesma geração não passam.
5. Rollback usa a mesma mutation com o ID de uma versão completa anterior,
   geração atual e motivo. Preserva linhas, arquivo e histórico de publicação.

Falha antes da publicação conserva a tabela ativa. Candidata interrompida não
é retomada automaticamente: preserve-a para diagnóstico e importe uma nova
versão identificada. Versões nunca são sobrescritas, mesmo se o conteúdo coincidir.
Não há cron de atualização, endpoint público de escrita ou expurgo automático.
Retenção de versões e limpeza de candidatos devem considerar os cursores em uso;
esta entrega conserva as versões para permitir reprodução e rollback.

Reprodução **somente no Convex local desta worktree**, com `bun run dev` ativo:

```powershell
# O certificado do portal da NF-e encadeia numa raiz Let's Encrypt que o Bun 1.4.0
# ainda não embute; a variável usa o repositório de certificados do sistema.
$env:NODE_USE_SYSTEM_CA = "1"
bunx bun@1.4.0 scripts/fiscal/fetch-references.ts
bunx bun@1.4.0 scripts/fiscal/reference-local.mjs stage .reference-data/ncm.json
bunx bun@1.4.0 scripts/fiscal/reference-local.mjs current ncm   # ou municipalities, cfop, cst-ibs-cbs, cclasstrib, ccredpres
# Use o versionId retornado e a geração lida, sem adivinhá-los:
bunx bun@1.4.0 scripts/fiscal/reference-local.mjs publish <versionId> <geracao> "Atualiza NCM"
# Para rollback, repita publish com o ID anterior e a nova geração corrente.
```

O utilitário recusa checkout principal, perfil legado e alvo remoto. Publicação
remota continua seguindo `DEPLOY.md` e autorização contextual. Em produção não
há tabela preenchida por esta entrega nem migração automática de datasets.

## Contrato e acesso

| Operação SDK                   | Endpoint GET                                        |
| ------------------------------ | --------------------------------------------------- |
| `listMunicipalities`           | `/v1/references/municipalities`                     |
| `getMunicipality`              | `/v1/references/municipalities/{code}`              |
| `listNcm`                      | `/v1/references/ncm`                                |
| `getNcm`                       | `/v1/references/ncm/{code}`                         |
| `listCfop`                     | `/v1/references/cfop`                               |
| `getCfop`                      | `/v1/references/cfop/{code}`                        |
| `listCstIbsCbs`                | `/v1/references/cst-ibs-cbs`                        |
| `getCstIbsCbs`                 | `/v1/references/cst-ibs-cbs/{code}`                 |
| `listCstIbsCbsClassifications` | `/v1/references/cst-ibs-cbs/{code}/classifications` |
| `listCClassTrib`               | `/v1/references/cclasstrib`                         |
| `getCClassTrib`                | `/v1/references/cclasstrib/{code}`                  |
| `listCCredPres`                | `/v1/references/ccredpres`                          |
| `getCCredPres`                 | `/v1/references/ccredpres/{code}`                   |

Todos exigem Bearer, `X-Environment`, escopo `references:read` e `companyId`
com concessão válida naquele projeto/ambiente. Os catálogos são compartilhados;
a empresa determina a autorização, não uma cópia particular da tabela.
Revogação, expiração, projeto inativo, mudança de concessão e empresa alheia são
reconferidos em cada chamada. A sessão humana usa membership e acesso à empresa,
sem fingir uma chave de integração. Escritas são exclusivamente internas.

Listas recebem `q`, `limit` de 1 a 50 e `cursor`. Busca é por prefixo do código
ou da descrição normalizada, sem acentos e sem distinguir maiúsculas. São índices
por versão+código e versão+descrição/código, sem varredura integral do catálogo.
`date` é `AAAA-MM-DD`, com calendário validado; o padrão REST é a data UTC da
requisição. Reenvie a data retornada nas páginas seguintes. `version` permite
consultar uma versão publicada anterior. O cursor inclui versão, data, busca e
última chave; mudança de parâmetros resulta em `INVALID_CURSOR`.

`listCstIbsCbsClassifications` lista os cClassTrib do CST de três dígitos
informado, da versão ativa do cClassTrib ou da pedida em `version`, com
`limit`, `cursor` e `date` como as demais listas. Não aceita `q`. CST sem
classificação responde página vazia; a resposta traz o manifesto do
cClassTrib, com a versão do CST em `parent`.

Cada resultado contém o manifesto completo e a data consultada. Nenhum DTO contém
storageId ou ID interno de versão. O contrato canônico está em
`packages/contracts/src/external.ts`, usando schemas de `references.ts`; OpenAPI,
referência e SDK seguem a geração/verificação da integração pelo SDK.

| Estado                  | Significado                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------- |
| `valid`                 | Dentro do intervalo informado, ou presença na data do snapshot.                        |
| `out_of_validity`       | Antes do início ou depois do fim conhecido, ambos inclusivos.                          |
| `validity_unknown`      | Snapshot consultado em outra data, ou início desconhecido em uma fonte por intervalos. |
| `not_found`             | Código exato ausente **nesta versão**, sem afirmar inexistência em toda a história.    |
| `UNAVAILABLE`, HTTP 503 | Nenhuma tabela completa foi publicada; não é lista vazia.                              |
| `NOT_FOUND`, HTTP 404   | Versão solicitada ausente ou ainda não publicada.                                      |

O download NCM vigente e as planilhas do portal não contêm todos os códigos extintos. O backend não
inventa esses registros nem promete histórico anterior à primeira coleta.
`31/12/9999` da fonte NCM vira fim não informado. A data da coleta não vira
início de vigência dos municípios. A UI expõe esses limites junto à fonte.

```ts
const result = await client.references.getNcm("01012100", { companyId, date: "2026-09-22" });
console.log(result.data.status, result.data.manifest.version);
```

## Fronteira e provas

Não foi criado `fiscal-references`. Os consumidores atuais precisam do DTO no
SDK, da regra de vigência no backend e da pesquisa no console. Contratos puros
ficam em `packages/contracts`, validação do arquivo em
`platform/convex/lib/referenceDataset.ts`,
coleta em `scripts/` e persistência no Convex. Nenhum deles exige um pacote
distribuível com payloads oficiais. Uma extração futura depende de consumo
independente demonstrado e da revisão de distribuição.

`platform/convex/references.test.ts` cobre domínio, HTTP, SDK, concorrência,
rollback e autorização, além da relação, dos percentuais e da consulta por CST
das tabelas do IBS/CBS. `scripts/lib/cfop-sheet.test.ts` e
`scripts/lib/rtc-sheets.test.ts` cobrem a leitura das planilhas, com XLSX
sintético. `tests/referenceCorpus.test.ts` verifica os hashes e
resultados do corpus. `apps/console/e2e/references.mjs` exercita Convex nativo,
datasets completos, API/SDK, navegação direta, pesquisa, paginação e mobile.
Veja os recibos e limites em evidence/75.

A conferência conjunta de referências e CNPJ
registra fontes, versões e disponibilidade no Convex local em 30/09/2026.
As condições de redistribuição foram
transferidas explicitamente para #83, com responsável e condição de saída.
