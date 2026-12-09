# Patches de dependências

Bun aplica os dois patches deste diretório pelo `patchedDependencies` do
`package.json` da raiz e pelo lockfile.

## Licença e aviso de modificação

Os dois pacotes são Apache-2.0, e o `LICENSE` de cada um continua no pacote
instalado. Os patches são modificações feitas pela Freecorps e ficam sob a
mesma Apache-2.0. Por decisão do
mantenedor de 20/10/2026, cada patch é o aviso de modificação exigido pela
cláusula 4(b): ele lista os arquivos alterados, e esta tabela registra autoria
e data.

| Pacote                           | Arquivos alterados pelo patch                                                                         | Desde      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------- |
| `@convex-dev/better-auth@0.12.5` | `dist/react/index.d.ts`, `dist/react/index.js`, `src/component/schema.ts`, `dist/component/schema.js` | 16/11/2026 |
| `convex-test@0.0.60`             | `dist/index.js`                                                                                       | 03/11/2026 |

Alterar um patch atualiza a data nesta tabela.

## Correção de tipos do Better Auth

`@convex-dev/better-auth@0.12.5` declara as opções do cliente React com um tipo
de plugin. A inferência de sessão resulta em `never` com Better Auth recente.
O patch corrige `dist/react/index.d.ts`, preservando os tipos específicos
dos plugins.

## Token do provider React por sessão

Em `dist/react/index.js` da 0.12.5, o hook que o `ConvexBetterAuthProvider`
entrega ao Convex é memoizado uma vez e guarda o `initialToken` do primeiro
render. Uma aba aberta com esse token continuava autenticada no Convex depois
que a sessão acabava, por exemplo quando outra aba saía: o evento `storage`
pedia a sessão de novo, o Better Auth respondia `null`, e o provider seguia
devolvendo o token antigo (#250). O patch troca `useUseAuthFromBetterAuth`
pelo da 0.13.0, que guarda o token em ref, associado ao `sessionId` do JWT, e
deixa de considerar a aba autenticada quando a sessão some. O resto do arquivo
é igual nas duas versões. `apps/console/src/session/auth.test.tsx` abre o provider
com o token antecipado, simula a saída em outra aba e falha sem o patch.

O mesmo patch acrescenta o índice `lastRequest` à tabela `rateLimit` do
componente, em `src/component/schema.ts` e `dist/component/schema.js`, usado
pela rotina descrita em [OBSERVABILITY.md](../docs/plataforma/OBSERVABILITY.md).

Base: [issue upstream #420](https://github.com/get-convex/better-auth/issues/420)
e [correção proposta #396](https://github.com/get-convex/better-auth/pull/396).
Mantemos Better Auth `1.6.33` fixado, sem retornar a versões anteriores para
contornar o erro. Bun aplica o patch pelo `patchedDependencies` e pelo lockfile.
O build do console no CI verifica a compatibilidade sem casts no aplicativo.

A 0.13.0 do componente, publicada em 04/11/2026, já traz as três correções:
o tipo `AuthClient` passa a ser estrutural, o token do provider fica por
sessão, e o índice `lastRequest` está em `src` e `dist`. Ela exige
`better-auth >=1.7.16 <1.8`, e a plataforma fixa a 1.6.33. Por decisão da #142,
o patch fica até a migração para Better Auth 1.7; essa migração sobe o componente para a 0.13.0 e retira o patch na mesma PR,
depois do build do console, dos testes de autenticação e da consulta de
limpeza de OBSERVABILITY.md.

## Arquivos guardados por actions no convex-test

`convex-test@0.0.60` roda uma query ou mutation por vez, sob uma trava, e grava
o arquivo que uma action guarda (`ctx.storage.store`, `ctx.storage.delete`)
numa transação própria. Para decidir se abria essa transação, o pacote
perguntava se alguma função segurava a trava, e não se quem gravava era uma
mutation. Uma action que guardava um arquivo enquanto outra função rodava
gravava na transação dessa outra função; se ela terminasse antes do hash do
arquivo, a gravação falhava com `Write outside of transaction`. Duas entregas
concorrentes de `platform/convex/privacyMail.test.ts` caíram nisso no CI.

O patch troca a pergunta em `writeToDatabase`, de `dist/index.js`: fora de uma
query ou mutation, a gravação abre a própria transação e espera a trava. Só os
testes usam o pacote; o runtime do Convex não muda.
`platform/convex/convexTestStorage.test.ts` segura a trava com uma mutation
enquanto uma action guarda um arquivo e falha sem o patch com o mesmo erro do
CI. A correção foi proposta em
[convex/convex-test#189](https://github.com/convex/convex-test/pull/189)
(#142), que o mantenedor fechou porque a 0.0.69 publicou outra equivalente:
`writeToDatabase` pergunta se o próprio contexto está numa transação.

Em 09/12/2026 (#450), a 0.0.76 sem o patch passou nesse teste, mas quebrou 99
testes de 37 arquivos de `vp run test:platform`. Desde a 0.0.69, toda versão
com a correção também fixa `Date.now()` no início de cada transação e não deixa
esse tempo ficar atrás do último commit, como o Convex real. Com o relógio
falso congelado, cada commit avança 1 ms; um teste que volta o relógio com
`vi.setSystemTime` vê o tempo do commit anterior. O patch fica na 0.0.60 até
os testes da plataforma avançarem o relógio entre commits sem voltá-lo e sem
fixar o milissegundo exato; essa migração retira o patch na mesma PR.

## Revisão a cada atualização

Revisado em 21/10/2026 (#294): os três patches continuam necessários. Nenhum
deles sai, nem uma dependência muda de versão, só para reduzir linhas. Bun
amarra cada patch à versão exata em `patchedDependencies`; subir a versão de um
desses pacotes exige portar o patch, retirá-lo com equivalente comprovado ou
manter a versão.

Em 09/11/2026 (#142), o patch do Workpool saiu: a 0.4.13 publica a mesma
correção de `src/component/shared.ts` (get-convex/workpool#242). Na mesma
data, o rate-limiter deixou de ser patch: o código, com as mudanças, foi para
[packages/convex-rate-limiter](../packages/convex-rate-limiter/README.md),
que também guarda as regras de mudança e rollback dos contadores.

| Pacote                    | Por que permanece                                                                                            | Próxima revisão                                                 | Prova antes de retirar ou portar                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@convex-dev/better-auth` | Tipos do cliente React sem `never`, token do provider por sessão e índice `rateLimit.lastRequest` da limpeza | Migração para Better Auth 1.7 com o componente 0.13.0           | `bun run build`, testes de autenticação (incluindo `apps/console/src/session/auth.test.tsx`) e a consulta de limpeza de OBSERVABILITY.md sem aviso |
| `convex-test`             | O arquivo guardado por uma action entra na transação de outra função concorrente                             | Testes da plataforma no relógio por transação da 0.0.69+ (#450) | `platform/convex/convexTestStorage.test.ts` sem o patch e `vp run test:platform`                                                                   |

Ao retirar o patch do Better Auth, confira que o índice `lastRequest` continua
no schema publicado: a rotina de limpeza o consulta, e ele nunca pode sumir
enquanto ela depender dele.

## Cache do console

O cache de consultas do console não tem patch, mas lê o registro interno de
`convex-helpers/react/cache`, fora da API documentada. `DropOnUnmount`, em
`apps/console/src/lib/convex-query.tsx`, fecha as assinaturas ociosas na hora em
que o cache da organização desmonta; sem ele, elas esperariam a expiração de
60 s depois de sair, trocar de organização ou perder o membership. Ele depende
de:

- `ConvexQueryCacheContext` exportado por `convex-helpers/react/cache/provider`,
  com valor `{ registry }`;
- `registry.queries` como `Map` de entradas com `evictTimer` (timer de expiração
  ou `null`) e `unsub()`, que fecha a assinatura no cliente Convex;
- `registry.subs` e `registry.idle`, zerados junto, e `end(id)` ignorando um id
  que já não está em `subs`, para a liberação tardia de uma página não fechar
  nada duas vezes.

`convex-helpers` fica fixado em versão exata (`0.1.129`) em `apps/console` e
`platform`. Ao atualizar, `bun run platform:check` confere os nomes e tipos, e
`apps/console/src/lib/query-cache.test.tsx` confere o comportamento: desmontar o
cache fecha as assinaturas ociosas e as mostradas sem timer pendente, e a
mudança de membership, a revogação, a saída, a reconexão e a troca de
organização fecham as da organização na hora. Se a biblioteca passar a
oferecer encerramento público do cache, troque o acesso interno por ele com os
mesmos testes.

O pedido upstream é a
[convex-helpers#1072](https://github.com/convex/convex-helpers/pull/1072),
que fecha as assinaturas quando o `ConvexQueryCacheProvider` desmonta, aberta em
09/11/2026 a partir do texto da
[#142](https://github.com/freecorps/freecorpsNFE/issues/142#issuecomment-6752925926).
Em 09/12/2026 ela seguia aberta, sem revisão do mantenedor, e a 0.1.139, a mais
recente, ainda não oferecia o encerramento. Decisão
([#451](https://github.com/freecorps/freecorpsNFE/issues/451)): o console
mantém o acesso interno, protegido pela versão exata e pelos testes acima. A
cada atualização do `convex-helpers`, confira a PR e o `provider` publicado;
quando uma versão trouxer o encerramento público, troque `DropOnUnmount` por
ele. Se a PR for fechada sem merge, registre aqui a resposta.
