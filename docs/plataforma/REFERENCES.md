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
fora do domínio declarado no schema (`packages/contracts/src/references.ts` e
`platform/convex/lib/referenceDataset.ts`). A planilha não declara o
significado de cada indicador além do nome da coluna; a plataforma repete nomes
e valores sem interpretá-los, e as transcrições da lei e dos regulamentos ficam
na fonte. No cCredPres, a alíquota de cada tributo é percentual quando a
planilha dá um número e texto quando dá uma regra ou fórmula, nunca os dois; o
início de vigência da linha é o primeiro dos dois tributos, e o fim só existe
quando os dois terminaram. A importação confere essa regra.

Percentual é texto decimal exato e canônico de 0 a 100, sem zero à esquerda:
`"60"` é 60%; `"05"` é recusado. A célula numérica é lida como o Excel a exibe, com 15 algarismos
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
2. `referenceLoad:stage` lê o blob, com teto de tamanho e de linhas, e confere
   formato, datas, códigos, ordem, duplicidades, contagem e hash. Só depois cria
   a candidata e grava as linhas em lotes.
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
`scripts/fiscal/fetch-references.ts` coleta as tabelas em `.reference-data/`, e
`scripts/fiscal/reference-local.mjs` faz `stage <arquivo>`, `current <dataset>`
e `publish <versionId> <geracao> "<motivo>"`, com o `versionId` e a geração
lidos da saída, sem adivinhá-los. Rollback é outro `publish` com o ID anterior e
a geração corrente. O utilitário recusa checkout principal, perfil legado e
alvo remoto. Publicação remota segue
[deploy-producao.md](../operacao/deploy-producao.md) e autorização contextual;
não há migração automática de datasets.

## Contrato e acesso

As rotas `GET /v1/references/...` e as operações do SDK estão na
[referência REST](../v1.0/API-REFERENCE.md). Todas exigem Bearer, `X-Environment`, escopo `references:read` e `companyId`
com concessão válida naquele projeto/ambiente. Os catálogos são compartilhados;
a empresa determina a autorização, não uma cópia particular da tabela.
Revogação, expiração, projeto inativo, mudança de concessão e empresa alheia são
reconferidos em cada chamada. A sessão humana usa membership e acesso à empresa,
sem fingir uma chave de integração. Escritas são exclusivamente internas.

Listas recebem `q`, `limit` e `cursor`. Busca é por prefixo do código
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
rollback e autorização das tabelas; `scripts/lib/cfop-sheet.test.ts` e
`scripts/lib/rtc-sheets.test.ts`, a leitura das planilhas, com XLSX sintético;
`tests/referenceCorpus.test.ts`, os hashes e resultados do corpus. As
condições de redistribuição seguem na #83.
