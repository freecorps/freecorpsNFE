# Contrato externo, SDK e quickstart

A API de documentos da plataforma usa `platform/convex`. O SDK está no npm como
`@freecorps/freecorpsnfe-sdk` 0.3.0, publicada em 12/12/2026 (#659), com o contrato 9.0.0; a 0.2.0 saiu em 08/12/2026 (#149). Até 03/11/2026 ele se chamava `@freecorps/sdk`, nome com que a
0.1.0 foi publicada em 01/11/2026 (#83). Plataforma e motor usam a licença Freecorps 1.0; o SDK cliente usa MIT; distribuição e bloqueios
por artefato estão no arquivo `LICENSING.md` da raiz do repositório.

## Fonte e atualização

O contrato é descrito em OpenAPI 3.1.0, e as URLs `/v1/*` não mudam entre
versões. As mudanças dos pacotes ficam no [CHANGELOG.md](../../CHANGELOG.md);
os campos dos documentos fiscais estão descritos em [DOCUMENTS.md](../plataforma/DOCUMENTS.md).

Até a 0.2.0, o SDK valida as respostas em modo estrito: um campo ou valor de
enum novo que o servidor passe a mandar chega como `INVALID_RESPONSE`, por isso
cada major abaixo pediu atualizar o SDK antes de ler pela versão nova. A partir
da 0.3.0, a [leitura tolerante](#leitura-tolerante-a-campo-novo) descarta o
campo desconhecido, mas modelo, evento ou estado novo ainda exige atualizar. Os
enums `model` e `payload.kind` crescem de forma aditiva: um `switch` exaustivo
sobre eles precisa de um ramo padrão.

| Major | O que mudou                                                                                                                                                                                                                                                                                                                                                              |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3.0.0 | `model: nfse` e `payload.kind: service-invoice`; `documents[]` dos lotes ABRASF, que só aparece em arquivos importados antes de 02/11/2026                                                                                                                                                                                                                               |
| 4.0.0 | Emissão NFS-e em sandbox (`/v1/issuances`), escopos `documents:issue` e `documents:cancel`, eventos `issuance.*` e `error.field`                                                                                                                                                                                                                                         |
| 5.0.0 | Endereço completo obrigatório do tomador no exterior em `createIssuance`, que o XSD da DPS exige (sem bairro, informe a região, o distrito ou `N/A`)                                                                                                                                                                                                                     |
| 6.0.0 | Evento `connection.release_withdrawn` (#422)                                                                                                                                                                                                                                                                                                                             |
| 7.0.0 | `declaredTotals`, `purpose` e `nt2026008` na NF-e completa e nos itens                                                                                                                                                                                                                                                                                                   |
| 8.0.0 | Evento `connection.history_limited` (#442), `nfe-status/2`, `nt2026006`, `SOURCE_COOLDOWN` e `sourceMaxNsu`, `ORGANIZATION_ARCHIVED` (409), `originalId` e `downloadDanfe`; publicado em 01/11/2026 como `@freecorps/sdk` 0.1.0. Um tarball 8.0.0 gerado antes da #602 não conhece `sourceMaxNsu`; só o gerado depois dela vale como 8.0.0                               |
| 9.0.0 | `invoiceDate` e `exchangeRule` na emissão, `taker.address.complement`, referências CFOP e IBS/CBS, modelos `65`, `57` e `67`, `gtin` nos itens, `payment` na NF-e, `error.reason` e `METHOD_NOT_ALLOWED` (405); publicado em 12/12/2026 com o SDK 0.3.0. O SDK 0.2.0 recusa como `INVALID_RESPONSE` toda NF-e completa, emissão em moeda estrangeira e erro com `reason` |

Depois da publicação, o 9.0.0 ganhou as operações `deleteWebhookEndpoint` e
`getIssuanceReadiness`: operação nova cabe no major publicado, e os métodos
ficam no SDK 0.4.0, ainda não publicado; com a 0.3.0, chame a rota por
`fetch`. O cadastro de destino de webhook passou a aceitar `Idempotency-Key`
opcional, e uma chave fora do formato, antes ignorada, agora é recusada com 400
`INVALID_REQUEST` e `reason` `IDEMPOTENCY_KEY_INVALID`, sem criar o destino.
O 10.0.0 declara essa chave (#1145): parâmetro opcional no OpenAPI e
`x-retry-policy: with-key`, valor novo da extensão. O SDK 0.4.0 repete o cadastro
que leva a chave e recusa, antes do envio, a chave vazia ou fora do formato; a
0.3.0 envia a chave e não repete.

No 10.0.0, ainda não publicado, a NFS-e que o site emite entra em
`documents/1` (#980), com `source: "issued-xml"`, a chave nacional de 50
posições em `key` (também no filtro), `payload.verificationCode: null` e
`companyRole` no resumo e no envelope
([DOCUMENTS.md](../plataforma/DOCUMENTS.md#campos-projetados-e-omitidos)).
NF-e, CT-e e NFS-e ABRASF não mudam de forma. A 0.3.0 descarta `companyRole`,
mas recusa com `INVALID_RESPONSE` o documento e a página que trazem essa NFS-e,
porque a chave de 50 posições e o código nulo não cabem nos tipos dela.

O 10.0.0 também traz `documentId` na emissão NFS-e (#1042), só depois de o
documento ser publicado
([ISSUANCE.md](../plataforma/ISSUANCE.md#api-rest)). A 0.3.0 descarta o campo e
lê a emissão. A 0.2.0 recusa com `INVALID_RESPONSE` toda emissão que o traz,
também na lista, na resposta do cancelamento, que o servidor já aceitou, e na de
`createIssuance` repetido com a mesma chave; antes da publicação, como no `202`
de uma emissão nova, ela continua lendo. No
webhook, `resource.documentId` não muda o envelope, e as duas o ignoram.

No 10.0.0, `accessKey` da emissão NFS-e aceita as letras do CNPJ do emitente
(#1374). A 0.3.0 e a 0.2.0 só conhecem dígitos e recusam com `INVALID_RESPONSE`
a emissão que as traz, possível hoje só no sandbox, e a página que a contém.
`accessKey` e a chave da NFS-e em `documents/1` também aceitam as letras do código
aleatório do leiaute 1.02, nas posições 46 a 49.

O 10.0.0 também traz `cancellationUnread` no resumo do documento (#1056), só com
`true` e só na NFS-e cujo cancelamento o fisco confirmou sem devolver o evento
([DOCUMENTS.md](../plataforma/DOCUMENTS.md#campos-projetados-e-omitidos)). As
versões publicadas não o conhecem: para elas, a nota segue `authorized`.

O 10.0.0 também traz `historyTruncated` na emissão de NFS-e e na de NF-e 55
(#1350), só com `true` e só quando os pedidos de cancelamento mais antigos, ou os
arquivos deles, ficaram fora da resposta. Os da nota e os do pedido mais recente
vêm sempre. A 0.3.0 descarta o campo; a 0.2.0 recusa com `INVALID_RESPONSE` só a
emissão de NFS-e que o traz.

O 10.0.0 também traz a empresa arquivada (#1040), que um gestor arquiva e
reativa no painel: o erro `COMPANY_ARCHIVED` (409) e o campo `archived` no
recurso empresa. `archived` só vem na empresa arquivada, com `true`; ausente quer
dizer ativa. `listCompanies` omite a arquivada e `getCompany` a devolve. Uma página
da lista pode vir vazia com `nextCursor`: siga até `nextCursor: null`. A 0.3.0
descarta `archived` e lê `COMPANY_ARCHIVED` (409) como `INVALID_RESPONSE`. A
0.2.0 continua lendo a empresa ativa e recusa com `INVALID_RESPONSE` só a
resposta que traz uma arquivada.

O 10.0.0 também traz a emissão de NF-e 55 no sandbox (#593, #595): as rotas
`/v1/nfe-issuances`, os escopos `nfe:issue` e `nfe:cancel`, sete eventos
`nfe_issuance.*` e os códigos de erro próprios
([NFE-ISSUANCE.md](../plataforma/NFE-ISSUANCE.md)). A 0.3.0 não tem os métodos e
recusa com `INVALID_RESPONSE`:

- o documento da NF-e emitida, as versões, os eventos e os arquivos dele, e a
  página da lista que o traz, pelo `source: "issued-xml"`;
- o destino que assina um evento `nfe_issuance.*`, a lista de destinos e a de
  entregas que o trazem. O `verifyWebhook` dela recusa o evento com
  `BODY_INVALID`, mesmo com a assinatura correta;
- `capabilities.get`, só com uma chave de sandbox que tenha `nfe:issue` ou
  `nfe:cancel`.

E traz as conexões de captura de CT-e no sandbox (`/v1/connections/cte`, #542) e
de NFS-e (`/v1/connections/nfse`, #982), com o erro
`CAPTURE_COMPANY_UNSUPPORTED`. A NFS-e capturada tem a chave de 50 posições, que a
0.3.0 também recusa. O `resource.service` dos webhooks `connection.*` não muda a
leitura.

Em `getCapabilities`, `models` e `webhookEvents` passaram de enum a lista de texto
no 10.0.0, e `webhookEvents` traz só os eventos cujo escopo a chave tem e o ambiente dela atende (#1144). A
lista de texto só vale para quem instalar a 0.4.0: a 0.3.0 já instalada leva o
enum dentro do pacote, e nenhuma mudança no contrato o alcança. O que devolve a
leitura a ela é o filtro por escopo do servidor, e por isso ela continua falhando
com um escopo de NF-e numa chave de sandbox. Nesse caso, atualize o SDK, use uma chave sem
esses escopos ou chame a rota por `fetch`. Um evento novo sob um escopo que já
existe, ou um modelo novo, voltaria a quebrar a 0.3.0. No TypeScript, um item de
`webhookEvents` passa a ser `string`: confira-o antes de usá-lo em `events` de
`webhooks.createEndpoint`, que continua enum.

`packages/contracts/src/external.ts` é a única definição editável das estruturas
REST. Os schemas Zod validam a borda HTTP e o cliente; `z.infer` deriva os
tipos TypeScript. `documents.ts` conserva a projeção explícita do modelo fiscal,
com tipos derivados dos schemas. Autorizações, concessões, transações, estados e
deduplicação continuam no domínio, independentes dos schemas externos.

A conversão nativa do Zod produz JSON Schema 2020-12, compatível com OpenAPI 3.1.
Não há transforms/coerções nos schemas; a conversão de query string para número
acontece somente na borda HTTP. [Conversão Zod](https://zod.dev/json-schema) e
[OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0.html).

```sh
bun run contracts:generate
bun run contracts:check --base origin/main
bun run sdk:build
bun run sdk:prove
```

Resumo, descrição e exemplo de pedido e resposta de cada operação ficam em
`packages/contracts/src/operationDocs.ts`, fora de `external.ts` para o SDK não
embutir os exemplos (#661). Os tipos ligam cada exemplo à sua rota, e
`packages/contracts/operationDocs.test.ts` valida cada um com os schemas da
rota e confere que só usa CNPJ, CPF e chaves fictícios com dígito válido. A
geração recusa operação sem resumo, descrição ou exemplo. A referência gerada
lista o formato de paginação de cada lista.

A descrição de cada parâmetro e dos campos de primeiro nível do corpo também
fica em `operationDocs.ts`: `fieldDocs` dá um texto por nome, usado em todas
as rotas, e `fieldDocsByOperation` o substitui onde o mesmo nome diz algo mais
estreito; um `.describe()` do schema em `external.ts` vale antes do texto
comum. A geração recusa parâmetro sem descrição (#661).

Os erros de cada operação ficam em
`packages/contracts/src/operationErrors.ts`. A lista junta os códigos que o
transporte dá a toda rota com chave (`INVALID_REQUEST`, `INVALID_API_KEY`,
`SCOPE_DENIED`, `ENVIRONMENT_DENIED`, `ORGANIZATION_ARCHIVED`, `RATE_LIMITED`,
`UNAVAILABLE`), `NOT_FOUND` quando a operação seleciona um recurso (id no
caminho, `companyId` ou `endpointId`) e os códigos que o domínio da rota lança,
menos o que ela nunca alcança (as leituras mantidas na custódia fria não dão
`ORGANIZATION_ARCHIVED`). O OpenAPI publica uma resposta por status, com o
schema `Error` do `default` e os códigos na descrição; o 429 declara
`Retry-After`. A verificação tem três partes: a geração recusa operação sem
erros declarados e operação com chave sem 401 ou 429; todo código do
vocabulário é declarado por alguma operação ou fica em `undeclaredErrors` com
o motivo; e toda recusa REST que um teste da plataforma recebe por
`platformTest` precisa estar declarada para a operação e o status, senão o
teste falha (`tests/helpers/declared-errors.ts`). Um código que nenhum teste
provoca fica conferido só pela leitura do código da rota.

O gerador produz [OpenAPI](openapi.json) e a referência em
`docs/v1.0/API-REFERENCE.md` no repositório. Ele não lê variáveis de ambiente
ou credenciais. O check recusa artefatos desatualizados. Os downloads de
`/developer/` saem do OpenAPI, deste guia e de `examples/` no build do console.

### Versionamento

Desde a decisão do mantenedor de 26/10/2026, o gate compara o contrato com o
**último contrato publicado**, e não com a base da PR. Um major ainda não
publicado aceita mudanças. A fonte de verdade é
[`packages/contracts/published.json`](../../packages/contracts/published.json),
com a versão, o commit do merge de onde saiu o SDK e o SHA-256 de
`docs/v1.0/openapi.json` naquele commit. O 8.0.0 tinha o commit no repositório
arquivado, que a cópia pública não tem, e por isso deixou a cópia em
`packages/contracts/published/openapi-8.0.0.json`. O gate lê o registro pelo Git e recusa commit, hash ou versão
que não batam com o registro. O CI não consulta o npm.

| Situação                                              | Gate                                                                       |
| ----------------------------------------------------- | -------------------------------------------------------------------------- |
| Nada publicado, ou major acima do publicado           | Aceita mudanças nesse major                                                |
| Mesmo major do publicado, com ou sem incremento minor | Recusa mudança de estrutura em operação/schema existente; aceita anotações |
| Major abaixo da base da PR ou do publicado            | Recusa                                                                     |

A base da PR continua sendo lida, nunca um baseline alterado junto da
implementação: em pushes, o SHA anterior do evento; nas chamadas manuais sem
esse SHA, o primeiro pai do checkout. Ela serve para recusar a redução do
major. Na primeira entrega a base não tem OpenAPI; os testes negativos do
comparador continuam obrigatórios.

Dentro do major publicado, o comparador é conservador: novas operações são
permitidas; mudanças em uma operação/schema existente, inclusive algumas
mudanças aditivas, exigem incremento major explícito. Isso evita aprovar
silenciosamente keywords desconhecidas, mas pode recusar mudanças compatíveis.

Desde a decisão do mantenedor de 14/12/2026 (#661), o comparador ignora o que
não muda nem os bytes de uma resposta nem o que um cliente valida:

- as anotações `summary`, `description`, `example`, `examples` e `tags`, em
  qualquer nível: operações, parâmetros, corpo de requisição, respostas, media
  types, cabeçalhos, schemas e esquemas de segurança. O nome de uma chave
  num mapa de nomes continua comparado (uma propriedade chamada
  `description`, por exemplo), e `enum`, `const` e `default` são comparados
  como dado;
- `servers` e `tags` na raiz; `servers` dentro de uma operação continua
  pedindo major;
- uma resposta nova com status de erro (4xx ou 5xx) igual ao `default` da
  operação, a menos de anotações;
- um cabeçalho novo numa resposta, só com `schema` e anotações, como
  `Retry-After` no 429. Um cabeçalho já declarado não sai e mantém tudo menos
  as anotações.

Parâmetro novo, mesmo opcional, status de sucesso novo, resposta removida e
qualquer outra mudança de schema continuam pedindo major.

Desde a #661, cada operação declara um status de erro por código que pode
responder. Depois de publicados, esses status fazem parte do contrato:
remover um status declarado, mudar o seu schema ou tirar um cabeçalho dele,
como o `Retry-After` do 429, exige major; acrescentar um status de erro igual
ao `default` continua permitido (prova: `packages/sdk/index.test.ts` › "once
published, refuses removing or changing a declared error status, accepts
adding one").

Um incremento major não substitui a revisão
de migração/versionamento da API pelo mantenedor. O último contrato publicado é o 9.0.0, em 12/12/2026 com o SDK 0.3.0;
documentos usam `documents/1`, e o envelope webhook usa `1`.

Pela política conservadora, a ampliação de enums de origem, eventos e erros
também pediu major. Enquanto um major não foi publicado, ele recebeu mudanças
sem outro major (decisão de 28/10/2026 para o 8.0.0, #600); por isso o mesmo
número 8.0.0 descreve pacotes diferentes antes e depois de cada mudança, e só o
tarball do registro publicado vale. Por exemplo, um SDK gerado antes da
#602 recusa `sourceMaxNsu` com `INVALID_RESPONSE`. O 8.0.0 também recebeu
`ORGANIZATION_ARCHIVED` e `originalId`
([ADR 0009](../adr/0009-custodia-fria-de-organizacoes-abertas.md), §§ 3 e 6)
e `downloadDanfe` (#402). O 9.0.0 recebeu `error.reason` e
`METHOD_NOT_ALLOWED` antes da publicação (#660).

O DTO documental segue em `documents/1`
porque as majors só acrescentaram campos, sem mudar o significado de nenhum.
Consumidores com enum fechado devem
atualizar o SDK ou o schema antes de ativar a captura ou assinar um evento novo.

### Versão do SDK

O SDK tem versão própria, separada da do contrato. Desde a #135, `bun run
sdk:compat`, na tarefa `ci:sdk`, compara a API TypeScript de `packages/sdk` com
a da última versão publicada e exige o incremento coerente em
`packages/sdk/package.json`. Como no contrato, uma versão ainda não publicada
aceita mais mudanças, e o CI não consulta o npm.

A fonte de verdade é
[`packages/sdk/published.json`](../../packages/sdk/published.json): versão
publicada, versão do contrato que ela embute, data, SHA-256 do tarball e o
`accepted.json` que o aceitou, e o SHA-256 da cópia das declarações em
`packages/sdk/published/<versão>/`. O SHA-256 cobre uma linha
`<sha256>  <caminho>` por arquivo, em ordem de caminho. O gate recusa uma cópia
editada e um registro cuja versão ou hash difira do `accepted.json`. Hoje o
registro guarda a 0.3.0 de 12/12/2026, com o contrato 9.0.0
(`docs/v1.0/evidence/659/2026-12-12`).

A comparação gera um `compat.ts` em memória (a cópia fica em
`.ci-results/135/compat.ts`, e o relatório em `.ci-results/135/sdk-compat.json`)
e pede ao compilador TypeScript, em cada caso, se os dois tipos são idênticos
e, se não forem, se um cabe no outro:

- **Rotas.** Em cada rota publicada, a entrada publicada precisa caber na
  atual, e a resposta atual, na publicada. Cada lado reúne o tipo exportado
  (`RequestOf`, `ResponseOf`) e o que `client.call<rota>` recebe e devolve.
  Rota removida é quebra; rota nova é aditiva.
- **Símbolos.** Cada export das entradas `.` e `./webhooks`. Símbolo removido é
  quebra; novo é aditivo. Funções comparam parâmetros como entrada e retorno
  como saída; constantes, como saída. Classes comparam o construtor e cada
  membro público, de instância e estático.
- **Métodos por recurso.** Cada recurso do cliente (`client.companies`,
  `client.webhooks`...) é comparado método a método, como uma classe: método
  removido é quebra, novo é aditivo, e os parâmetros entram como entrada e o
  retorno como saída (`. FreecorpsClient.companies.list (parâmetros)`).
- **Tipos exportados.** `typeDirections`, em `scripts/lib/sdk-compat.mjs`, diz
  se o integrador monta o tipo (entrada, como `ClientOptions`) ou o recebe
  (saída, como `WebhookEnvelope`). Um tipo fora dessa lista, um tipo genérico
  e uma função genérica ou sobrecarregada precisam ficar idênticos.
- **Campos.** Um campo removido, inclusive opcional, dentro de arrays e de
  `Record`, é quebra, mesmo que os tipos ainda caibam um no outro; um campo
  opcional novo é aditivo. Um campo que vira `any` é quebra. A busca desce até
  32 níveis e reprova o que passa disso. Ela junta os campos das variantes de
  uma união: se ainda sobra um objeto, tirar a variante que tinha um campo
  conta como quebra, embora estreite a saída; se não sobra objeto
  (`{ a } | null` → `null`), a saída mais estreita é aditiva, como estreitar um
  enum. Na entrada, trocar um objeto com campos por `unknown`, `{}` ou
  `Record<string, unknown>` conta como quebra, embora aceite mais: a regra
  erra para o lado da quebra.

As declarações dos dois lados precisam compilar: um import quebrado ou um nome
desconhecido na cópia publicada reprova o gate em vez de virar `any`. O
resultado é `igual`, `aditiva` ou `quebra`, com cada diferença nomeando a rota,
o símbolo, o membro ou o campo.

| Mudança desde a versão publicada                           | Antes de 1.0                | A partir de 1.0           |
| ---------------------------------------------------------- | --------------------------- | ------------------------- |
| Igual, no mesmo major do contrato                          | nenhum incremento           | nenhum incremento         |
| Aditiva                                                    | versão acima da publicada   | versão acima da publicada |
| Quebra, ou contrato num major acima do publicado com o SDK | minor acima (0.1.x → 0.2.0) | major acima               |
| Versão do SDK ou major do contrato abaixo do publicado     | recusa                      | recusa                    |

O gate compara tipos. Uma mudança de comportamento com os mesmos tipos
(validação em tempo de execução, retentativas, prazo) não aparece nele e segue
a revisão. A compatibilidade de um SDK antigo com respostas novas do servidor
continua com o gate do contrato.

**Quem publica.** O mantenedor, por entrega, com
`scripts/distribution/publish-packages.mjs` e 2FA, como descreve
[release.md](../operacao/release.md#publicar-um-lote-aceito) (decisão de
12/11/2026 na #135). Não há publicação automática nem cadência fixa: a PR que
muda a API sobe a versão, e a publicação vem quando uma entrega que muda o SDK
é aceita. A PR do recibo grava o registro novo a partir dos bytes aceitos:

```sh
bun run sdk:compat --record <tarball> --accepted docs/v1.0/evidence/<n>/<data>/accepted.json --published-at <data ISO>
```

O comando confere o SHA-256 do tarball no `accepted.json`, copia `types/` para
`packages/sdk/published/<versão>/`, lê a versão do contrato das declarações e
regrava `published.json`. A cópia da versão anterior pode sair na mesma PR.

Uma versão acima da aceita sai privada até o aceite dela: `sdk:build` grava
`private: true`, sem `publishConfig`, no manifesto do tarball, e a prova de
distribuição recusa um tarball público numa versão que o registro de aceite em
`scripts/lib/distribution.mjs` não tem. A versão entra nesse registro para o
aceite do mantenedor na issue da entrega, e o lote, o hash do tarball e o
recibo ficam em `docs/v1.0/evidence/<issue>/<data>/`.

## Chamar a API pelo SDK

Desde a 0.2.0, cada recurso da API é uma propriedade do cliente, com um
método por operação do contrato:

```ts
const companies = await client.companies.list({ limit: 20 });
const document = await client.documents.get(documentId, { companyId });
const xml = await client.documents.downloadOriginal(artifactId, { companyId });
await client.webhooks.rotateSecret(endpointId, { expectedVersion: 3, overlapMs: 3_600_000 });
```

A coluna "Método do SDK" da [referência gerada](API-REFERENCE.md) liga cada
`operationId` ao seu método. Os métodos saem de
`packages/sdk/src/resources.ts`, que `bun run contracts:generate` gera do mesmo
OpenAPI (`scripts/lib/sdk-resources.mjs`) e `bun run contracts:check` confere:

- **Recurso.** É o primeiro segmento do path depois de `/v1`. Um segmento
  composto agrupa pelo substantivo inicial, no plural: `/v1/webhook-endpoints`
  e `/v1/webhook-deliveries` ficam em `client.webhooks`, e
  `/v1/document-artifacts`, em `client.documents`.
- **Método.** É o `operationId` sem o nome do recurso: `listCompanies` vira
  `companies.list`, `rotateWebhookSecret` vira `webhooks.rotateSecret` e
  `documentItems` vira `documents.items`. Sem o nome do recurso, o
  `operationId` fica como está (`connections.controlCapture`).
- **Argumentos.** Os parâmetros de path vêm primeiro, um por argumento, na
  ordem da rota. Depois vem um objeto com os campos de query e de body juntos;
  ele não existe quando a operação não tem nenhum dos dois
  (`client.imports.confirm(importId, fileId)`) e é opcional quando nenhum campo
  é obrigatório. Por último vêm as opções de `call`: `idempotencyKey` e
  `signal`. A chave de idempotência nunca entra no objeto de campos.
- **Query e body.** O SDK manda para a query os nomes que a rota declara na
  query e todo o resto para o body. Nenhuma rota tem o mesmo nome nos dois, e
  a geração recusa uma rota que tenha: a saída é renomear o campo no contrato.
- **Downloads binários.** `documents.downloadOriginal`,
  `documents.downloadDanfe`, `issuances.downloadArtifact` e
  `nfes.downloadIssuanceArtifact` chamam `downloadOriginal`, `downloadDanfe`,
  `downloadIssuanceArtifact` e `downloadNfeIssuanceArtifact` do cliente, com
  uma tentativa só, e aceitam apenas `signal` nas opções. O upload de bytes
  continua em `client.upload(ticket, bytes)`, e as partes de uma exportação, por
  ticket, saem de `client.downloadExport` ([fluxos prontos](#fluxos-prontos)).
- **Paginação.** Cada lista com cursor entra em `paginatedRoutes`, gerado em
  `resources.ts` com o formato da página que a resposta tem (`page`,
  `top-level` ou `items`, os três da
  [referência](API-REFERENCE.md#paginação)). `client.paginate` segue o cursor
  por ele, e uma lista nova entra sem mudar o SDK. Uma lista paginada sem
  `cursor` na query para a geração.

Os métodos chamam `client.call`, que continua disponível como a forma de baixo
nível, com `path`, `query` e `body` separados:

```ts
await client.call("listCompanies", { path: {}, query: { limit: 20 }, body: {} });
```

As duas formas têm a mesma validação, as mesmas retentativas, o mesmo prazo e
a mesma exigência de `idempotencyKey`. O receptor de exemplo recebe um
cliente com `call`, para que testes e provas possam envolvê-lo.

O cliente nunca segue redirecionamento, para que a API key não vá a outro
destino: pede com `redirect: "manual"` e recusa qualquer resposta 3xx, ou o
redirecionamento opaco do navegador, como `NETWORK_ERROR`, sem pedir o
destino. O `fetch`, o padrão ou o passado em `fetch` nas opções, é chamado
como função, sem o cliente como `this`; o padrão é o `globalThis.fetch` do
momento de cada pedido. Desde a 0.3.0, isso deixa o SDK
rodar no Cloudflare Workers sem adaptador (#472): o workerd recusa `fetch` com
outro `this` e aceita só `"follow"` e `"manual"`. A 0.2.0 pede
`redirect: "error"` e chama o `fetch` como método do cliente; no Workers, ela
precisa deste `fetch` nas opções, que mantém a regra:

```js
async function workersFetch(input, init) {
  const response = await fetch(input, { ...init, redirect: "manual" });
  if (response.status >= 300 && response.status < 400) throw new TypeError("Redirect refused");
  return response;
}
```

### Fluxos prontos

A 0.4.0, ainda não publicada, acrescenta ao cliente quatro métodos para o que
todo integrador reescrevia sobre as rotas. Cada passo é um `call`, com a mesma
validação, as mesmas retentativas, o mesmo prazo e a mesma chave de
idempotência; os métodos só decidem o passo seguinte
(`packages/sdk/src/flows.ts`).

- **`paginate(nome, entrada, opções?)`** devolve um iterador assíncrono com
  os itens de todas as páginas, seguindo o cursor até `null` pelo formato de
  `paginatedRoutes`. A entrada é a de `call`; um `cursor` dado é o ponto de
  partida. Um 429 da admissão espera o `Retry-After` (até 60 s) e repete a
  mesma página, até três vezes. Um erro de página interrompe depois dos itens
  já entregues e traz em `cursor` o cursor da página que falhou (`null` na
  primeira): passado como `query.cursor`, retoma dali. Se a API devolve um
  cursor já consultado, inclusive o de partida, os itens da página lida são
  entregues e o iterador falha com `INVALID_RESPONSE`, sem ler a mesma página
  outra vez; esse erro não tem ponto de retomada, e `cursor` vem `null`. Cada
  página é uma chamada na cota de 60 por minuto da chave: uma lista de
  milhares de itens leva minutos e disputa a cota com o resto do sistema; use
  `limit` alto e filtros.
- **`waitForOperation(operationId, { timeoutMs, intervalMs, maxIntervalMs,
  signal })`** consulta a operação até `succeeded`, `failed` ou `paused` e a
  devolve. A primeira leitura é imediata; o intervalo começa em 1 s e dobra
  até 10 s, e `intervalMs` abaixo de 1.000 é recusado. O limite REST é de 60
  chamadas por minuto por chave e 120 por organização
  (`platform/convex/lib/restLimits.ts`), somadas todas as chamadas: um
  segundo por leitura é o mais rápido que a espera vai, e ela desacelera daí.
  Em `retry_wait`, espera até `nextAttemptAt`, dentro do intervalo máximo.
  Erro com `retryable` ou `TIMEOUT` de uma leitura espera o intervalo seguinte
  ou o `Retry-After`, o maior; os outros erros param a espera. O prazo
  (`timeoutMs`, 5 minutos por padrão) vale também para a leitura em curso,
  cancelada nele, e nenhuma leitura, nem a retentativa de uma, começa sem
  tempo restante, mesmo se o intervalo volta atrasado: a espera falha
  com `WAIT_TIMEOUT` no prazo. `signal` cancela com `ABORTED`. Nenhum dos dois
  para a operação.
- **`downloadExport(exportId, { signal })`** devolve um iterador assíncrono
  com `{ part, bytes }` de cada parte, na sequência do manifesto. Cada parte
  pede o próprio ticket (60 segundos) logo antes do download e tem tamanho e
  SHA-256 conferidos com o manifesto (`INVALID_RESPONSE` se divergirem). O
  manifesto precisa trazer as sequências 0 a `parts - 1`, sem buraco, e o
  total de `parts` da exportação; senão, `INVALID_RESPONSE`, sem entregar um
  pacote incompleto como inteiro. Um 429 com `Retry-After` de até 60 s no
  ticket ou no download espera e pede outro ticket, até três vezes; o 429 vem
  da admissão, antes de qualquer efeito. Acima de 60 s, a recusa volta ao
  chamador. As partes são JSON Lines com gzip. Exportação
  `running` falha com `EXPORT_NOT_READY` (`retryable`); `failed`, `revoked` ou
  `expired`, com `EXPORT_UNAVAILABLE`. A revogação no meio chega como a recusa
  da API, depois das partes já entregues.
- **`importXml({ companyId, files }, { idempotencyKey, wait, signal })`**
  recusa antes de qualquer hash o lote fora do contrato (quantidade, nome,
  tamanho, chave de idempotência) e o `signal` já cancelado. Depois calcula o
  SHA-256 de cada arquivo com Web Crypto, reserva com a chave, lê o lote e,
  para cada arquivo, segue o estado guardado: `reserved` pede ticket e envia;
  `uploaded` confirma; aceito usa a operação existente; `expired` falha com
  `UPLOAD_EXPIRED`. O ticket e a confirmação não têm
  retentativa automática no `call`, mas um 429 da admissão os repete depois do
  `Retry-After` (até 60 s, três vezes), porque a recusa vem antes de qualquer
  efeito. Antes de enviar, confere tamanho e SHA-256 de cada XML com o lote:
  outro conteúdo sob a mesma chave falha com `IDEMPOTENCY_CONFLICT`, como a
  reserva no servidor já recusa. Um envio com resposta perdida relê o lote e
  segue se o arquivo ficou `uploaded`; se a reserva venceu no caminho, falha
  com `UPLOAD_EXPIRED`. Uma confirmação sem resposta (rede, prazo ou 502/503/504) relê
  o lote antes de repetir, e a repetição devolve a operação da primeira; se
  a repetição também ficar sem resposta, uma nova leitura decide, e sem
  operação no lote o erro volta
  ([IMPORTS.md](../plataforma/IMPORTS.md)). Se a releitura falhar, o erro dela
  traz o do passo perdido em `cause`. O `WAIT_TIMEOUT` diz o `importId`. Repetir a chamada
  inteira com a mesma chave e os mesmos arquivos retoma a mesma importação, sem
  reenviar bytes nem aceitar outra operação. Com `wait` (padrão), espera as
  operações com um prazo só para todas e devolve o lote relido, com o
  `documentId` de cada arquivo; `wait: false` devolve depois da confirmação.

`FreecorpsError` ganhou `retryAfterMs`, o `Retry-After` da resposta em
milissegundos, ou `null`, e `cursor`, o ponto de retomada de `paginate`. O
último parâmetro do construtor é um objeto `{ retryAfterMs, cursor, cause }`. Os exemplos em `examples/` continuam chamando cada
operação por `call`, porque compilam contra a versão publicada
(`scripts/contracts/examples-published-sdk.test.ts`); a espera do
`quickstart.ts` começa em 1 s, dobra até 10 s e deixa o `Retry-After` com o
`call`.

## Instalação independente

Num projeto consumidor, instale pelo npm:

```sh
npm install @freecorps/freecorpsnfe-sdk
```

O SHA-256 de cada tarball publicado e a prova de instalação pelo registry
ficam no recibo da entrega que o publicou, como
`docs/v1.0/evidence/659/2026-12-12` para a 0.3.0.

O roteiro completo para o consumidor fica em `/docs/` da instalação,
com downloads, PowerShell, Bash e diagnósticos. A geração abaixo é para
quem tem acesso ao código-fonte e quer testar um tarball local.

Com Bun 1.4.0 e dependências instaladas, `bun run sdk:build` produz
o tarball em `.ci-results/74/`, com a `version` de `packages/sdk/package.json` no nome.
Copie esse arquivo para um consumidor limpo, junto dos três exemplos em `examples/`. Não copie
`node_modules`. No comando abaixo, troque `VERSAO` pela do arquivo.

```sh
npm init -y
npm install ./freecorps-freecorpsnfe-sdk-VERSAO.tgz
```

O artefato contém JS ESM e declarações TypeScript, com Zod como dependência.
Não instala Convex, React, Clerk ou Better Auth. Os schemas são incorporados ao
artefato a partir da fonte canônica; não existe uma segunda definição editável.
O verificador em `@freecorps/freecorpsnfe-sdk/webhooks` usa somente Web Crypto e pode ser
importado separadamente. Node 22 e 24 são os runtimes alvo; o receptor usa
`node:sqlite` e requer Node 22.13+ ou 24. Confira o runtime efetivamente exercitado
no recibo da entrega. Não há alegação de testes em outros runtimes.

## Jornada em sandbox

Use uma instalação de teste autorizada e uma empresa de demonstração. O XML em
`apps/console/public/examples/nfe-demonstracao.xml` é sintético e corresponde à
empresa de demonstração. Crie um projeto, conceda a empresa em sandbox e gere
uma chave restrita com `documents:import`, `documents:read` e, para cadastrar o
receptor, `webhooks:manage`. A chave pode ser obtida pelo console; o cliente REST
não depende de sessão humana nem de certificado fiscal.

No painel, use Primeiros passos → Explorar demonstração para preparar a
empresa sintética. Em Primeira chamada do projeto, copie a URL da API e o
companyId dessa empresa. A URL da API é diferente
da URL do painel e da URL do túnel; informe a origem sem `/v1`.
Os escopos da chave precisam caber na concessão. Se `companies:read` estiver
marcado por padrão, desmarque-o ou conceda também esse acesso ao projeto.

Primeiro configure o receptor e seu destino na área Webhooks, assinando
`document.received`, `document.updated`, `document.event_received` e
`import.completed`. O backend exige HTTPS público; um túnel de teste deve expor
somente o receptor sintético. Regras DNS/IP/porta e TLS são as mesmas da entrega de webhooks.

No diretório do consumidor, em terminal Bash:

```sh
export FREECORPS_BASE_URL='http://127.0.0.1:PORTA_HTTP_LOCAL'
export FREECORPS_COMPANY_ID='ID_DA_EMPRESA'
export FREECORPS_API_KEY='CHAVE_RESTRITA_DE_TESTE'
export FREECORPS_IDEMPOTENCY_KEY='importacao-sintetica-001'
export FREECORPS_XML='./nfe-demonstracao.xml'
node quickstart-curl.mjs
node --experimental-strip-types quickstart.ts
```

Use a mesma chave de idempotência nos dois comandos para conferir a mesma
reserva, operação e documento. Use outra chave para conferir uma nova reserva
com deduplicação documental. Os exemplos reservam, obtêm ticket, enviam os bytes,
confirmam, aguardam a operação e consultam JSON e todas as páginas de itens.
Cada exemplo repete a reserva internamente: `reused: true` pode aparecer na
primeira execução. Compare os IDs entre comandos para verificar a identidade.
`summary.resourceVersion` é a revisão pública do recurso, diferente de
`version.id` e `version.sha256`, que identificam a versão processada e o XML.
A operação pode concluir enquanto `summary.projectionState` ainda está `pending`.
Quando a projeção fiscal termina, ela pode emitir `document.updated` e avançar
`resourceVersion` de 1 para 2, mantendo a mesma versão processada e o mesmo XML.
Isso não indica outra importação: confira os IDs, o hash, o estado da projeção
e os eventos. Repetir a confirmação da mesma intenção não cria nova operação.
O curl usa Node apenas para coordenar os processos e ler JSON, sem SDK. A chave
e o token de upload entram no curl por stdin, sem argumentos de processo ou URL.

`GET /v1/capabilities` exige chave vigente e ambiente correto. Informa capacidades
implementadas, não concede permissões nem depende dos escopos da chave, menos em
`webhookEvents`, que traz os eventos cujo escopo a chave tem e o ambiente atende. Numa
chave de sandbox, `models` traz `55`, `57`, `65`, `67` e `nfse`; a NF-e 55, a
NFC-e 65, o CT-e 57 e o CT-e OS 67 entram por importação,
e a NFS-e é emitida em sandbox, com transporte simulado; numa chave de
`production`, a empresa que ativou a emissão real emite na Sefin Nacional. As NFS-e ABRASF
importadas antes de 02/11/2026 continuam legíveis.
`models` acompanha `capabilities`: `55` aparece com `documents.read`, `65`,
`57` e `67` só com `documents.import` (#540, #560), e `nfse`
com `documents.issue` ou com a captura de NFS-e. Numa chave de sandbox, `capabilities` lista `companies.read`, `documents.import`,
`documents.read`, `documents.issue`, `documents.cancel`, `webhooks`,
`references.read`, `connections.read`, `connections.write` e `registry.read`. Conexões de captura NF-e, `connection.attention_required` e
`connection.release_withdrawn` estão disponíveis; a consulta de CNPJ usa `/v1/registry/cnpj/{cnpj}`. Trate
valores desconhecidos como capacidades futuras, sem falhar. `environment`
devolve o ambiente da chave. `limits` vem sempre; `importFiles` e
`importBytes` valem só onde há `documents.import`.

No site, uma chave de produção só responde quando alguma das suas empresas tem,
ou já teve, a captura de NF-e, a captura de NFS-e
([CAPTURE.md](../plataforma/CAPTURE.md)) ou a emissão real
([ISSUANCE.md](../plataforma/ISSUANCE.md#liberação-da-emissão-real)) liberada.
`capabilities` traz só o que a Produção atende: `companies.read`,
`documents.read` e `webhooks` com qualquer uma das três; `connections.read` e
`connections.write` com uma captura; `documents.issue` e `documents.cancel` com
a emissão real. Como `55` acompanha `documents.read`, aparece em `models` mesmo
quando só a emissão foi liberada; `nfse` aparece com a emissão real ou a captura
de NFS-e (ADR 0018). Importação, referências e consulta de CNPJ ficam no
sandbox. `connections.*` não diz qual das duas capturas a abriu; a rota da
outra, se nunca foi liberada, responde `NOT_FOUND`. Quando a liberação de uma
captura é retirada, ou a captura é cortada no deployment, restam dela
`companies.read`, `documents.read` e `connections.read`, para ler e exportar o
que já foi capturado. Quando a emissão é retirada ou cortada, as capacidades dela continuam
na lista, mas emitir passa a ser recusado e cancelar segue a
[liberação](../plataforma/ISSUANCE.md#liberação-da-emissão-real). Com várias
empresas na chave, uma capacidade aparece quando a Produção a atende para ao
menos uma delas, a mesma regra da entrada de cada rota; cada chamada ainda
confere a empresa pedida.

## Identidades, números e erros

- `Idempotency-Key` e hash canônico do pedido preservam a intenção por projeto e
  operação. A mesma chave com outro conteúdo produz `IDEMPOTENCY_CONFLICT`.
- A identidade documental inclui escopo de organização, empresa e ambiente,
  modelo e chave fiscal. Outro projeto autorizado pode consultar o mesmo documento;
  a chave do cliente não concede acesso fora das suas concessões.
- SHA-256 identifica os bytes do artefato original, não o pedido nem o evento.
- `eventId` identifica a mudança lógica; `deliveryId` identifica sua entrega a um
  destino. Reenvio conserva essas identidades. `requestId` identifica uma chamada.

Valores fiscais e quantidades são strings decimais exatas, inclusive zeros finais.
Não use `Number`, `parseFloat` ou arredondamento binário. Timestamps numéricos usam
milissegundos; datas fiscais preservam a representação documental. Não há conversão
das escalas do motor legado para esta API. Estados de processamento, completude e
situação fiscal são distintos. Um XML importado não comprova consulta ao fisco.

O cliente preserva `code`, `status` e `requestId` nos erros. `retryable` também
considera a segurança da operação: escritas sem idempotência e uploads de uso
único retornam `false`, mesmo se o erro HTTP permitir retry. Seu timeout
padrão é de 30 segundos para o conjunto de tentativas. Leituras JSON e escritas
explicitamente idempotentes admitem no máximo dois retries; a chave e o corpo são
preservados. Numa rota de chave opcional (`with-key`, hoje só
`createWebhookEndpoint`), o SDK só repete quando a chave foi enviada: sem ela, a
repetição criaria outro destino. 429/502/503/504 e falha de transporte
permitem retry, respeitando Retry-After e cancelamento, inclusive quando um gateway devolve HTML, texto ou
corpo vazio. Um erro JSON com `retryable=false` impede retry automático.
Desde a 0.4.0 (#1147), uma espera que não cabe no que resta do prazo falha na
hora com a recusa recebida (`RATE_LIMITED` e `retryAfterMs`, por exemplo) ou com
`NETWORK_ERROR`; `TIMEOUT` fica para o prazo que acaba durante uma tentativa. Vale
o mesmo quando a espera cabia, mas voltou atrasada, com o prazo já vencido
(#1277). Nos dois casos, `detail` diz que a nova tentativa não foi enviada, depois
da mensagem da API ou sozinho, quando ela não veio (`NETWORK_ERROR` e gateway sem
JSON, em que era `null`): o erro descreve a última tentativa, não o desfecho do
pedido no servidor. O recuo sem `Retry-After` é fixo, sem variação aleatória: são
no máximo cinco repetições curtas, e a recusa em massa, o 429 da admissão, traz o
próprio instante. Um 429 sem `Retry-After` não se repete desde a 0.4.0 (#1146): vem de um
limite por ação, que vale o minuto inteiro, ou de duas exportações em andamento,
e a repetição curta só gastaria as chamadas da chave. O erro continua com
`retryable`, porque o mesmo pedido pode ser aceito mais tarde.
Edição, exclusão e rotação de webhook, upload, confirmação
e controles de operação não são repetidos automaticamente. Os downloads binários
(`downloadOriginal`, `downloadDanfe`, `downloadIssuanceArtifact` e
`downloadNfeIssuanceArtifact`) fazem uma tentativa; o chamador pode repetir essa
leitura, também depois de `TIMEOUT` ou de conexão cortada. Desde a 0.4.0 (#1259),
o 429, 502, 503 ou 504 que um gateway responde sem JSON a um download, inclusive
às partes de `downloadExport`, sai como nas chamadas JSON: `INVALID_RESPONSE` com
`retryable: true` e `retryAfterMs`. Após perda de resposta
no upload, consulte a importação antes de obter outro ticket. Timeouts não apagam
nem desfazem o que o servidor já aceitou.

### Recusa local e a migração da 0.3.0 para a 0.4.0

O cliente valida o pedido contra o contrato antes de enviá-lo. Desde a 0.4.0
(#1147), a recusa sai como a da API: `INVALID_REQUEST`, com `status` 0, e a
primeira falha em `reason` (o vocabulário de `error.reason`), `field` e `detail`.
A classificação é a mesma função que a borda REST usa (`issueCause`, em
`packages/contracts/src/errors.ts`). O valor recusado, que pode ser segredo ou
dado fiscal, não aparece no erro.

Quem trata erros da 0.3.0 precisa conferir estes pontos:

- **Chave de idempotência.** O código local `IDEMPOTENCY_KEY_REQUIRED`, que valia
  para a chave ausente e para a malformada, deixou de existir. O `code` é
  `INVALID_REQUEST` e o `reason` diz qual foi: `IDEMPOTENCY_KEY_REQUIRED` ou
  `IDEMPOTENCY_KEY_INVALID`. No cadastro de webhook, onde a chave é opcional, a
  chave vazia é `IDEMPOTENCY_KEY_INVALID`. Compare `error.reason`, não
  `error.code`.
- **Espera maior que o prazo.** O que chegava como `TIMEOUT` no fim do prazo
  chega na hora com a recusa recebida. Trate `RATE_LIMITED` e espere
  `retryAfterMs` antes de chamar de novo. O `detail` e a `message` desse erro
  trazem também o aviso de que a nova tentativa não foi enviada (#1277): compare
  `code`, não o texto.
- **429 sem `Retry-After`.** Não é mais repetido, com qualquer `maxRetries`
  (#1146). Espere o minuto seguinte ou, com duas exportações em andamento, o fim
  de uma delas, e chame de novo.
- **Download com outro tipo.** Um 200 cujo `Content-Type` não é o documentado nem
  `application/octet-stream`, como a página HTML de um proxy, falha com
  `INVALID_RESPONSE` em vez de devolver os bytes como arquivo fiscal (#1259). A
  resposta sem `Content-Type` continua aceita. Um `fetch` simulado que responde
  `new Response("<xml/>")` declara `text/plain`: passe o tipo no teste. As partes
  de `downloadExport` seguem conferidas por tamanho e SHA-256.
- **Id só de pontos.** `"."` e `".."` mudavam a rota chamada, e a API respondia
  `NOT_FOUND`. Um parâmetro de path formado só por pontos é recusado antes do
  envio, com `INVALID_REQUEST`, `reason` `INVALID_FORMAT` e o nome em `field`
  (#1259). A regra é do SDK; o schema de `id` no contrato não mudou.

### Leitura tolerante a campo novo

Desde a 0.3.0 (contrato 9.0.0, #659), o SDK lê cada resposta, inclusive o
corpo de erro, sem os campos que não conhece: um campo que um contrato mais
novo acrescentar a um objeto é descartado, em qualquer profundidade, e a
chamada devolve o que o SDK conhece. O resto da validação continua: tipo,
formato, campo obrigatório e valor de enum fora da lista ainda falham com
`INVALID_RESPONSE`. Um modelo, evento ou estado novo continua exigindo
atualizar o SDK. Nessa falha, `detail` (também na mensagem) diz o caminho do
primeiro campo recusado e o código do Zod, como
`resposta fora do contrato do SDK em data.payload.model (invalid_value)`, ou
o status quando ele não é o documentado.

Os schemas do contrato continuam estritos: o servidor não envia campo fora do
contrato, e o OpenAPI mantém `additionalProperties: false`. A tolerância vale
só para a leitura no SDK. `getCapabilities` devolve `apiVersion` como versão
semântica, não como o literal da versão embutida, para que um SDK anterior
leia a resposta de um major mais novo; compare-a com a do SDK se precisar
saber se ele está atrasado. `models`, `capabilities` e `webhookEvents` são listas de
texto pelo mesmo motivo: um enum ali derruba a descoberta inteira a cada valor
novo (#1144). A 0.2.0, do contrato 8.0.0, não tem essa
tolerância.

### IDs depois da reativação

Uma organização aberta que passou pelo arquivo econômico volta com IDs novos
em documentos, versões, arquivos originais, importações, arquivos de lote,
operações, emissões e artefatos de emissão
([ADR 0009, §6](../adr/0009-custodia-fria-de-organizacoes-abertas.md#6-ids-antigos)).
O ID que a integração guardou antes continua valendo: as rotas aceitam o ID de
qualquer ciclo, no caminho, em `versionId` e em `documentId` de
`createExport`, e respondem o recurso atual, com o `id` novo. O recurso que
voltou traz `originalId`, o primeiro ID que ele teve, também no
`resource.originalId` dos webhooks emitidos depois da reativação. Um recurso
nunca arquivado não tem `originalId`. Um ID anterior de outra organização
nunca resolve e responde `NOT_FOUND`.

Para deduplicar, guarde `originalId ?? id`. A chave de idempotência compara o
ID exatamente como foi enviado: repetir um pedido de antes do arquivamento com
o ID antigo devolve a mesma operação, agora com o ID novo; o ID novo com a
mesma chave é outro pedido e responde `IDEMPOTENCY_CONFLICT`. As referências
dentro de um recurso (`operationId`, `artifactId`, `versionId`, `documentId`)
já vêm com os IDs novos.

## Emissão NFS-e em sandbox

O contrato 4.0.0 acrescentou `createIssuance`, `getIssuance`, `listIssuances`,
`cancelIssuance` e o download dos artefatos, no SDK `client.issuances.create`,
`get`, `list`, `cancel` e `downloadArtifact`, descritos em
[ISSUANCE.md](../plataforma/ISSUANCE.md#api-rest). A chave precisa de `documents:issue` para
emitir e de `documents:cancel` para cancelar, com a empresa declarada, perfil
NFS-e e concessão do projeto em sandbox. `createIssuance` e `cancelIssuance`
exigem `idempotencyKey` (uma por intenção de nota ou de cancelamento) e
respondem `202`: aceito não é autorizado. Acompanhe `issuance.state` por
`getIssuance` ou pelos webhooks `issuance.*`. Valor e alíquota são texto
decimal (`"1500.00"`, `"2.5"`); um número é recusado antes da rede.

Erros de validação da emissão trazem `FreecorpsError.field` com o caminho do
campo (`taker.document`), e `FreecorpsError.missing` lista os campos do perfil
que faltam à emissão, pelo canal do município ou pelo IBS/CBS
(`NFSE_ROUTE_PROFILE_INCOMPLETE`). Toda recusa traz a mensagem da API em
`FreecorpsError.detail`, repetida em `message` (`Freecorps: INVALID_REQUEST:
Valor acima do máximo: limit.`), e, quando a API diz qual verificação recusou o
pedido, a causa em `FreecorpsError.reason` (`MALFORMED_JSON`, `REQUIRED`,
`UNKNOWN_FIELD`, lista no schema `Error` do [openapi.json](openapi.json)), com o campo em
`field` (#660). Decida pelo `code`; `reason` explica e pode ganhar valores. O transporte do sandbox é simulado e a NFS-e sai com
"sem validade fiscal". Antes de emitir, `client.issuances.getReadiness({
companyId })` (SDK 0.4.0) devolve `ready`, os `blockers` com o código de erro
que o pedido responderia e as atividades do perfil, cujo `code` vai em
`activityCode`. O exemplo `examples/nfse-issuance.ts` consulta a prontidão,
escolhe a atividade, emite, acompanha o estado e baixa o XML autorizado; o mesmo método baixa o PDF do DANFSe (artefato `danfse`).

Na captura NF-e, retomar um bloqueio 656 antes da janela da Receita recebe
`SOURCE_COOLDOWN` (409); o SDK não repete a chamada e expõe em
`FreecorpsError.nextAllowedAt` o instante, em epoch ms, a partir do qual a
retomada é aceita. A API manda `retryable: true`, mas o SDK expõe
`retryable === false`, porque só repete 429/502/503/504; o integrador espera
`nextAllowedAt` e então envia a retomada de novo. Com a organização em custódia fria (arquivo econômico, ADR 0009), as rotas de dados fiscais e as escritas da própria organização arquivada respondem `ORGANIZATION_ARCHIVED` (409), e não `SCOPE_DENIED` (403) nem `NOT_FOUND`; não é falta de permissão, e repetir não adianta até a reativação. Um recurso inexistente e um recurso de outra organização continuam respondendo `NOT_FOUND`. Continuam `listCompanies`, `getCompany`, `getCapabilities`, `listWebhookEndpoints`, `editWebhookEndpoint` só para desligar (`active: false`, demais campos iguais) e `rotateWebhookSecret`. `getCapture` traz `sourceMaxNsu`, o último NSU informado
pela Receita, `null` até a primeira consulta respondida.

## Receptor e verificador

`sdk-webhook-receiver.mjs` recebe os bytes originais antes de qualquer JSON parser.
O verificador confere HMAC-SHA256, headers assinados, versão, timestamp e segredos
da janela de rotação, com os vetores da entrega de webhooks. O relógio e a tolerância são explícitos;
a tolerância padrão é cinco minutos. Consulte `docs/plataforma/WEBHOOKS.md` no repositório para a
concatenação exata e a taxonomia. Falha de assinatura/replay temporal retorna 400;
falha temporária ao consultar o documento retorna 503 e permite nova entrega.
Em `connection.history_limited`, o receptor guarda `data.lost` e `data.decidedBy`
na mesma transação da deduplicação, mesmo que uma versão mais nova da conexão
tenha chegado antes: a perda aceita não depende da ordem das entregas.

Crie um arquivo de segredos protegido, fora do código e do controle de versão:

```json
[{ "version": 1, "secret": "SEGREDO_EXIBIDO_NO_CADASTRO" }]
```

Esse arquivo não vem nos downloads. Crie `segredos-locais.json` na pasta do
consumidor, por exemplo com `notepad .\segredos-locais.json` no Windows.
Substitua o texto entre aspas pelo **segredo do webhook**, não pela API key.
Salve JSON válido em UTF-8 sem BOM e confira que não foi acrescentado `.txt`.
O modelo usa a versão 1 de um destino recém-criado. Guarde o segredo antes
de dispensar a tela, pois não será exibido novamente.

Na rotação, acrescente o segredo novo e mantenha o anterior com `validUntil`
igual ao `previousUntil` da resposta, em milissegundos. O receptor relê
esse arquivo a cada entrega. Configure no terminal do receptor:

```sh
export FREECORPS_ENVIRONMENT='sandbox'
export FREECORPS_WEBHOOK_SECRETS_FILE='./segredos-locais.json'
export FREECORPS_WEBHOOK_DATABASE='./eventos.sqlite'
node sdk-webhook-receiver.mjs --serve
```

O receptor compartilha `FREECORPS_BASE_URL` e `FREECORPS_API_KEY` do quickstart.
Persistência de `eventId`, versão do recurso e efeito local ocorre na mesma
transação SQLite. Depois de verificar a assinatura, consulta o documento pela API
autenticada. Se a API já apresenta uma versão posterior, guarda essa versão para
evitar regressão. Reiniciar o processo conserva a deduplicação. Efeitos externos
exigem sua própria outbox/idempotência; o exemplo não promete exatamente uma vez.

## Passo a passo no Windows PowerShell

Use Node 22.13 ou mais recente, exigido pelo `node:sqlite` do receptor; o ensaio usou
Node 22.23.4. Mantenha os arquivos do exemplo numa pasta exclusiva.
O ensaio usou três terminais nessa pasta: túnel, receptor e importação.
O SDK já deve estar instalado para executar o receptor ou o exemplo TypeScript.

1. No terminal do túnel, use o executável obtido na
   [página oficial do cloudflared](https://developers.cloudflare.com/tunnel/downloads/).
   Salve-o na pasta do teste com o nome `cloudflared.exe` e execute:

   ```powershell
   .\cloudflared.exe --version
   .\cloudflared.exe tunnel --url http://127.0.0.1:8787
   ```

   Espere `Registered tunnel connection` e mantenha o terminal aberto.
   Se o comando não for reconhecido, confira o arquivo e o prefixo `.\`.
   A URL `https://….trycloudflare.com` é temporária; se ela mudar,
   atualize o destino no painel.

2. Em Webhooks → Novo destino, informe a URL do túnel seguida de `/webhook`.
   Assine Documento recebido, Documento atualizado, Evento fiscal recebido
   e Importação concluída. Clique em Criar destino e preencha o arquivo
   `segredos-locais.json` descrito acima com o segredo exibido.

3. Execute o bloco abaixo **nos terminais do receptor e da importação**.
   Cada janela PowerShell tem suas próprias variáveis. Obtenha a URL da API
   e o ID da empresa em Primeira chamada do projeto. No serviço hospedado, a
   URL da API é `https://api.nfe.freecorps.com.br`.

   ```powershell
   $env:FREECORPS_BASE_URL = Read-Host 'URL da API, sem /v1'
   $env:FREECORPS_COMPANY_ID = Read-Host 'ID da empresa de demonstração'
   $chave = Read-Host 'Chave de API do projeto' -AsSecureString
   $env:FREECORPS_API_KEY = [System.Net.NetworkCredential]::new('', $chave).Password
   Remove-Variable chave
   $env:FREECORPS_ENVIRONMENT = 'sandbox'
   $env:FREECORPS_XML = './nfe-demonstracao.xml'
   $env:FREECORPS_IDEMPOTENCY_KEY = 'importacao-sintetica-001'
   ```

4. No terminal do receptor, execute antes da primeira importação:

   ```powershell
   $env:FREECORPS_WEBHOOK_SECRETS_FILE = './segredos-locais.json'
   $env:FREECORPS_WEBHOOK_DATABASE = './eventos.sqlite'
   $env:PORT = '8787'
   node sdk-webhook-receiver.mjs --serve
   ```

   Espere `Receptor disponível em /webhook` e deixe o terminal aberto.
   O SQLite é criado automaticamente. O segredo é lido apenas quando chega
   uma entrega; a mensagem de início não valida seu conteúdo. Se mudar a porta,
   use o mesmo número no comando do túnel.

5. No terminal da importação, execute `node quickstart-curl.mjs` e depois
   `node --experimental-strip-types quickstart.ts`. Compare IDs, hash do XML
   e versões dos resultados. Confira o documento no painel em sandbox.

6. Em Webhooks, espere Entregue / HTTP 204 e consulte o SQLite no terminal
   da importação:

   ```powershell
   @'
   const { DatabaseSync } = require('node:sqlite');
   const db = new DatabaseSync('./eventos.sqlite', { readOnly: true });
   console.log('Eventos:', db.prepare('SELECT count(*) AS total FROM events').get());
   console.table(db.prepare('SELECT id, version, effects, document IS NOT NULL AS documentPresent FROM resources ORDER BY id').all());
   db.close();
   '@ | node
   ```

   Guarde as contagens. Reenvie a **mesma entrega já confirmada**, aguarde outro
   HTTP 204 e consulte novamente. Sem novas importações ou eventos no intervalo,
   contagem de eventos e efeitos por recurso devem permanecer iguais.
   Eventos distintos podem produzir efeitos adicionais. `documentPresent=1`
   é esperado para conteúdo documental consultado; eventos de importação
   não exigem esse campo.

7. Se cadastrou o destino depois de importar, defina
   `$env:FREECORPS_IDEMPOTENCY_KEY='importacao-sintetica-002'` e execute
   novamente o exemplo para gerar outra conclusão de importação. Um XML
   conhecido pode gerar `import.completed` sem novo `document.received`.

8. Ao terminar, guarde apenas evidências sanitizadas, desative o destino,
   revogue a chave de teste, encerre túnel e receptor com Ctrl+C, feche os
   terminais e remova o arquivo de segredos.

### Diagnóstico durante o quickstart

| Sintoma                                    | O que conferir                                                                                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pausada, zero tentativas, envio desativado | O servidor não tentou entregar. O operador habilita o transporte no deployment autorizado; depois, reenvie a entrega. Destino ativo não habilita o transporte.           |
| Túnel conectado, sem entrega               | URL atual com `/webhook`, mesma porta no túnel/receptor, ambos os terminais abertos e histórico em Ver tentativas. Abrir a URL no navegador não testa o POST do webhook. |
| HTTP 400                                   | JSON do arquivo, segredo e versão do destino, relógio e bytes da entrega. Não exponha o segredo no relato.                                                               |
| HTTP 503                                   | Terminal do receptor, URL da API, chave vigente, `documents:read`, empresa e ambiente; pode haver falha na consulta documental.                                          |
| `Defina FREECORPS_…`                       | Execute o bloco de variáveis nesse terminal, não apenas na janela da importação.                                                                                         |
| Avisos Type Stripping ou SQLite            | No Node 22 do ensaio, não impediram a conclusão. Confira o resultado final ou a mensagem de início do receptor.                                                          |
| `MODULE_TYPELESS_PACKAGE_JSON`             | No projeto novo e exclusivo do teste, `npm pkg set type=module` declara ESM e remove esse aviso. Não é necessário para interpretar um resultado já concluído.            |

O envio depende da configuração de cada instalação: o operador ativa o
transporte no deployment, e isso não substitui a prova no destino escolhido.

## Prova e limites

`bun run sdk:prove` reconstrói o tarball a partir do checkout atual antes de
instalá-lo num consumidor temporário limpo. Não certifica um pacote anterior
com o SHA atual. A prova executa
os 14 vetores, duplicação, versão antiga e reabertura do SQLite. Essa prova usa
resposta documental sintética. `scripts/proofs/prove-webhooks.mjs --sdk` acrescenta a
jornada dos dois exemplos e o receptor empacotado contra Convex nativo local,
com HTTPS real para os eventos sintéticos. O ensaio recusa recibos de pacote
reprovados, de outro HEAD ou de checkout sujo, e confere o hash do tarball.
Recibos e limites ficam em
`docs/v1.0/evidence/74`. O aceite exige os critérios e recibos descritos nesse registro.
