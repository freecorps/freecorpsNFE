# Projetos, concessões e chaves de API

Backend em `platform/convex`, painel em `apps/console`. Better Auth identifica
pessoas; a chave identifica um projeto da organização, sem criar uma sessão
humana.

Projeto e concessão servem às integrações: API keys e webhooks. Pessoas no
console trabalham direto na empresa, sem escolher projeto
([Console sem projeto](#console-sem-projeto), [ADR 0005](../adr/0005-console-sem-projeto.md)).

## Permissões e identidade

| Ator                                        | Gestão de integrações                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------- |
| Owner/admin                                 | Projetos de integração da organização e empresas que a organização administra          |
| Developer                                   | Projetos criados pelo próprio membership ativo e empresas concedidas a esse membership |
| Operator/viewer, anônimo ou membro removido | Sem acesso à gestão de projetos/chaves                                                 |

Developer pode conceder escopos de leitura e `webhooks:manage`. Escritas
fiscais e administrativas permanecem limitadas ao papel. Owner/admin têm
o catálogo completo. Cada criação/alteração revalida o ator na mutation,
inclusive quando uma action gerou o segredo antes dessa transação.
`validationAccess` não participa desta autorização.

`projects` reserva referência externa única por organização. Repetir nome
e referência devolve o projeto acessível existente; divergência ou projeto
inacessível responde `PROJECT_CONFLICT`, sem revelar seu ID. Alterações exigem
a versão observada. Projeto e chave têm limite de empresas, e as listas
administrativas são paginadas.

`projectCompanies` concede empresa, escopos e ambientes. Uma chave seleciona
um subconjunto de empresas e escopos, com um único ambiente. A autorização REST
é a interseção entre a chave e cada concessão vigente. Reduzir o acesso do
projeto afeta as chaves existentes. Revogar uma concessão incrementa sua época;
conceder novamente não reativa chaves da época anterior. Desativar um projeto
invalida todas as suas chaves, mesmo após reativação.

As credenciais pertencem ao projeto, não à sessão ou ao emprego de quem as criou.
Remover o criador ou sua concessão humana impede novas operações administrativas,
mas não encerra integrações existentes. Owner/admin podem revogar a chave,
remover a empresa do projeto ou desativá-lo. O retorno de um developer removido
não recupera automaticamente a administração de seus projetos antigos.

Empresas de demonstração aceitam apenas sandbox. O modelo reconhece sandbox e
production; o deployment de validação atende somente sandbox e mantém
`FISCAL_ENV=disabled`. Homologação fiscal não é um ambiente do produto.

## Segredo e ciclo de vida

- Uma action usa Web Crypto para gerar `fnfe_...`. O banco guarda SHA-256,
  prefixo de identificação e metadados, nunca o segredo original.
- Criação e rotação devolvem `secretOnce` uma única vez. Listas não retornam
  hash nem segredo. Auditoria conserva ator, alvo, ação e data, sem credenciais.
- Criação e rotação exigem login por senha recente
  (`RECENT_LOGIN_REQUIRED`, [Organizações](ORGANIZATIONS.md)).
- A data de expiração é obrigatória, futura e inteira em milissegundos UTC.
  REST usa o relógio do servidor e recusa exatamente em `expiresAt`.
- Revogação é idempotente e bloqueia novas chamadas após sua confirmação.
- Rotação cria outra credencial atomicamente e consome o direito de rotacionar
  a anterior. A coexistência padrão é zero e tem teto, sempre limitada pela
  expiração anterior. A substituta preserva ou reduz validade,
  empresas e escopos. Duas rotações concorrentes não criam duas substitutas.
  Para renovar a validade, crie uma chave nova e revogue a anterior.
- Com uma [empresa arquivada](OPERATIONS.md#empresa-arquivada) (#1040), conceder
  ou editar o acesso dela e criar chave que a inclua são recusados com
  `COMPANY_ARCHIVED`. A rotação passa, para a integração não perder a leitura do
  histórico, e revogar também.

O painel descarta o segredo ao fechar, navegar, trocar organização, desconectar
ou perder o contexto autorizado. Respostas atrasadas não recuperam um segredo
de formulário desmontado/fechado. O valor não vai para URL, localStorage,
sessionStorage, exemplos, analytics, capturas, HAR ou traces.
O evento `pagehide` limpa estado e DOM antes de uma navegação completa poder
preservar a página no cache de Voltar/Avançar do navegador.

A listagem distingue chaves invalidadas pelo projeto e concessões alteradas.
Rotação só é oferecida quando há uma empresa na época/ambiente vigente e pelo
menos um escopo que a chave antiga, o projeto e o ator ainda permitem. O
formulário começa sem empresas ou escopos ocultos que o usuário perdeu.

## Projetos no painel

A chave herda por padrão as empresas e os escopos concedidos ao projeto no
ambiente escolhido; marcar menos restringe. Nenhuma empresa some por causa de
escopo: se uma empresa marcada não tem um escopo marcado, a tela mostra o que
falta. O servidor continua exigindo chave ⊆ concessão.

`projects.get` devolve `deploymentEnvironment`, o ambiente base do
deployment (`PRODUCT_ENV`; `sandbox` no site). Os ambientes que uma concessão
ou chave nova pode nomear para cada empresa vêm de
`projects.offeredEnvironments` e do campo `offeredEnvironments` de
`projects.companies`: o ambiente base e, no site, `production` enquanto a
captura de NF-e ([liberação fiscal](CAPTURE.md#liberação-fiscal-no-site)), a
captura de NFS-e ([ADR 0018](CAPTURE.md#liberação-da-captura-nfs-e-adr-0018)) ou a
emissão real ([liberação da emissão](ISSUANCE.md#liberação-da-emissão-real))
da empresa estiver liberada. Ali, com uma captura, a chave de produção lê
empresa e documentos capturados, consulta e controla essa captura e gerencia
webhooks; com a emissão, emite, cancela e lê as NFS-e e gerencia webhooks.
Importação, referências e CNPJ continuam só no sandbox. A ajuda da concessão
diz o que Produção alcança para a empresa escolhida, conforme
`projects.productionReleases` (#479); com todas as liberações retiradas, diz o que
`environmentServed` ainda atende, e só a empresa que nunca abriu Produção lê que
a API recusa as chamadas (#1189). `projects.grantCompany` recusa com `ENVIRONMENT_DENIED` um ambiente novo na
concessão que `environmentOffered` não oferece para a empresa (#493). O
ambiente que a concessão ativa já tem continua: depois de desativada a
captura, a concessão salva com Produção segue editável e removível, mas
Produção retirada dela, ou de uma concessão removida, só volta com uma das
três liberações em vigor. Na chave nova, Produção fica desativada enquanto
nenhuma empresa concedida a oferece.

A aba de webhooks não decide Produção por `offeredEnvironments`, que diz só o
que uma concessão nova pode nomear: depois de retirada a emissão, os destinos
de Produção continuam listados e entregues; depois de retirada a captura, só
listados, para desativar ou excluir (#1040), e, se foi a de NFS-e, ainda
entregues as notas já capturadas (#1134). Ela segue o campo `webhookProduction` de `projects.companies`, calculado
por `environmentServed`, que também diz o motivo quando Produção não é servida
(#1012).

O servidor confere a chave de produção no site: criar uma exige uma
dessas liberações em cada empresa da chave (`environmentOffered`), senão
`ENVIRONMENT_DENIED`; a rotação só exige que a empresa ainda seja atendida em
leitura, o que inclui a captura desativada. Ligar a captura de NF-e revoga as
chaves de `production` da organização que alcançam a empresa; ligar a
emissão real, só as que têm escopo de emissão; ligar a de NFS-e, nenhuma.

Desativar o projeto, revogar chave, remover o acesso de uma empresa, desativar
destino de webhook e reenviar uma entrega pedem confirmação em diálogo modal
(`ConfirmDialog`), com a recusa do servidor no próprio diálogo.

### Conectar meu sistema

O percurso guiado (#512, `apps/console/src/projects/connect-system.tsx`, rota
`…/developer/connect[/:projectId]`) leva do projeto à primeira chamada sem
juntar nada no servidor: chama `projects.create`, `projects.grantCompany` e
`keys.create`, com as mesmas validações, limites e erros das abas. Só `owner`,
`admin` e `developer` chegam a ele. As empresas vêm de
`projects.grantCandidates`, uma consulta só de leitura e paginada, com o mesmo
acesso ao projeto que `projects.companies`. Depois de criado o projeto, só o
`projectId` vai para o endereço; nenhum segredo ou escolha fica na URL ou no
armazenamento do navegador. Em Produção do site, `servedScopes` oferece, dos
escopos que o papel concede, os das capturas (`releasedProductionScopes`, de
`packages/contracts`, a mesma lista que o servidor usa em `releasedPurposes`) e
os de emitir e cancelar NFS-e, da emissão real. Essa oferta não depende de qual
liberação a empresa escolhida tem: o servidor confere a empresa em cada chamada
(`environmentServed` e, para emitir e cancelar, também a
[liberação da emissão](ISSUANCE.md#liberação-da-emissão-real)).

Retomar não duplica nem amplia em silêncio. O passo atual sai do servidor
(`projects.get`, `projects.companies`, `projects.grantCandidates` e
`keys.usable`, só com as chaves em vigor; o histórico completo é de Chaves de
API), e as regras ficam em funções puras de `connect-system.tsx`,
cobertas por `apps/console/src/projects/connect-system.test.tsx`. Como
`projects.grantCompany` substitui escopos e ambientes, mandar só o preset
retiraria acesso de outras chaves: a proposta mantém tudo o que a concessão
salva tem, acrescenta só o que falta e só envia depois de a pessoa confirmar a
diferença, com o `expectedVersion` lido (`GRANT_CHANGED` se mudou nesse
meio-tempo). Se a concessão salva tem um escopo que o papel não concede, o
servidor recusaria a lista inteira (`SCOPE_DENIED`), e o painel bloqueia antes.
O passo da chave só conta como concluído com uma chave que cobre o escolhido e
segue utilizável; como o segredo não volta, o painel oferece gerar outra e
revogar a anterior. O painel não declara a integração pronta: isso só a
primeira chamada prova.

A aba Primeira chamada é a jornada do guia público `/docs/primeira-chamada`
(#514): importar a NF-e sintética com `quickstart-curl.mjs` e consultar o
documento, na empresa de demonstração, porque o XML de exemplo só vale para
ela. O teste `apps/console/src/projects/integration-flow.test.tsx` confere que
os escopos são os das rotas que o script chama no OpenAPI, que o guia traz os
mesmos comandos e a mesma tabela de erros e executa o verificador de
`X-Fnfe-Signature` contra os vetores de
`packages/contracts/fixtures/webhooks.json`.

## Contrato REST disponível

As rotas de empresas (`GET /v1/companies` e `GET /v1/companies/:id`) e as
demais estão na [referência REST](../v1.0/API-REFERENCE.md), com OpenAPI e SDK
em [SDK.md](../v1.0/SDK.md); as de operações, em [OPERATIONS.md](OPERATIONS.md).
No site, uma chave de `production` lista só as empresas que a Produção atende
(`environmentServed`): as que têm, ou já tiveram, a captura de NF-e, a captura
de NFS-e ou a emissão real liberada. IDs são strings opacas; consumidores
não dependem de `_id`, `_creationTime`, schema ou docs internos do Convex.
Cadastro declarado não significa autorização fiscal. O cursor é vinculado à
chave e ao ambiente e nunca concede acesso por si próprio; cada página
revalida as concessões e pode ficar vazia após uma revogação. O servidor gera
o `requestId`, sem confiar em valores do consumidor.

Na instalação hospedada, o quickstart e os downloads do console usam o endereço
público da API, que registra o IP de cada acesso. Outras instalações usam o
host do backend configurado no build. `companies:write`, `certificates:read` e
`certificates:write` não têm rota REST; conceder um escopo não cria rota nova.

## Auditoria e medição

`integrationAudit` registra alterações na mesma transação. Consultas REST
de empresas autorizadas gravam recibos em `apiUsageEvents`, deduplicados por
requestId, sem URL, corpo, segredo, hash da chave ou conteúdo da empresa. Não
há escrita em contador global ou `lastUsedAt` no caminho de cada chamada; a
leitura com sucesso soma num total espalhado por chave, rota e minuto
([OBSERVABILITY.md](OBSERVABILITY.md#linha-por-chamada-e-total-das-leituras-641)).
O [limite técnico REST](USAGE.md#proteção-das-requisições-rest) atua antes da
consulta. Recusas têm diagnóstico amostrado e não criam recibos. Os recibos
antigos são compactados em totais, sem apagar histórico fiscal
([retenção](USAGE.md#retenção)). Esses totais não são cobrança nem dashboard de
consumo.

## Dependência para a importação

Projetos, concessões e geração de chaves são a base de autorização da
importação. Owner/admin podem conceder `documents:import` para uma empresa e
ambiente; developer não pode ampliar seus escopos para essa escrita. A gestão
de operações consome a mesma credencial em `operations.reserve` e na consulta
REST de operações. A rotação permite consultar e reencontrar a intenção com a
substituta; não altera a credencial de origem da operação nem contorna a
revalidação de execução.

## Provas de execução

`platform/convex/keys.test.ts` cobre REST e funções diretas, concessões,
concorrência, rotação e tempo.

## Consulta documental

[DOCUMENTS.md](DOCUMENTS.md) consome `documents:read`; o reprocessamento exige
também `documents:import`.

## Emissão NFS-e

`documents:issue` autoriza pedir emissões e `documents:cancel`, pedir
cancelamentos; consultar uma emissão aceita qualquer um dos dois. Só owner e
admin os concedem, e `documents:import` não autoriza emissão
([ISSUANCE.md](ISSUANCE.md)).

## Console sem projeto

Decisão dos sócios de 09/10/2026, registrada na
[ADR 0005](../adr/0005-console-sem-projeto.md). Pessoas no console trabalham na
empresa: membership ativa, acesso do membro à empresa (`findCompany`; gestores
veem todas, os demais pelas `companyGrants`) e papel. A regra fica em
`memberAccess` (`platform/convex/lib/operationAccess.ts`).

| Papel       | Leitura no console (documentos, importações, emissões, captura, operações) | Escrita (importar, reprocessar, emitir, cancelar, consultar CNPJ, controlar captura e operações) |
| ----------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `owner`     | Todas as empresas                                                          | Sim; transferir captura e aplicar cadastro também                                                |
| `admin`     | Todas as empresas                                                          | Sim; transferir captura e aplicar cadastro também                                                |
| `operator`  | Empresas concedidas a ele                                                  | Sim                                                                                              |
| `viewer`    | Empresas concedidas a ele                                                  | Não (`SCOPE_DENIED`)                                                                             |
| `developer` | Não (`SCOPE_DENIED`); só pelas integrações que administra                  | Não; operações de projetos que administra só em `webhooks:manage`                                |

Sem acesso à empresa a resposta é `NOT_FOUND`; sem membership, membership
removida ou outra organização, `ACCESS_DENIED`. Municípios, NCM e o resultado
salvo da consulta CNPJ seguem com qualquer membro com acesso à empresa.

O que o console cria pertence ao projeto de sistema da organização
(`kind: "console"`, referência vazia), criado na primeira escrita por
`ensureConsoleProject`. Ele não tem concessões, chaves nem webhooks, não
aparece em `projects.list`/`projects.get` e não aceita edição, concessão,
chave ou webhook (`canManageProject` é falso). As chaves de idempotência das
pessoas ficam no namespace dele; `operations.reserve` recusa operação de
pessoa em projeto de integração. Uma chave apontando para o projeto do
console é recusada como inválida.

As listas do console são por empresa e incluem o que as integrações criaram.
A escrita, porém, vale só para registros do projeto do console: lote,
operação e captura de uma integração respondem `INTEGRATION_RECORD` com o nome
dela, e o console orienta a geri-los pela integração. Cancelar NFS-e é a
exceção: owner/admin/operator cancelam emissões de qualquer origem, notificando
só o projeto dono. Aceitar a perda de uma lacuna da captura é a outra (#442,
[ADR 0008](../adr/0008-perda-fiscal-em-captura-de-integracao.md)):
só o owner decide, com motivo registrado, como na captura do console, e a
captura segue na integração.
O contrário não vale: a chave de um projeto não enxerga lotes, emissões ou a
captura criados pelo console, porque pertencem ao projeto do console; os
documentos resultantes continuam disponíveis a qualquer chave com
`documents:read` da empresa. Revogar a concessão de uma integração não tira o
acesso das pessoas. A matriz por domínio está em
`platform/convex/consoleAccess.test.ts`.
