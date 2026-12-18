# Patches de dependências

Hoje nenhum pacote roda com patch. Quando um entrar, Bun o aplica pelo
`patchedDependencies` do `package.json` da raiz e pelo lockfile, e esta
página registra o motivo, a prova antes de retirá-lo e a próxima revisão.

## Licença e aviso de modificação

Por decisão do mantenedor de 20/10/2026, cada patch é o aviso de modificação
exigido pela cláusula 4(b) da Apache-2.0 quando o pacote tem essa licença: ele
lista os arquivos alterados, e uma tabela nesta seção registra pacote,
arquivos e data de cada patch em uso. O `LICENSE` do pacote continua no
pacote instalado, e o patch, modificação feita pela Freecorps, fica sob a
mesma licença. Alterar um patch atualiza a data na tabela.

## Better Auth (retirado)

De 16/11/2026 a 10/12/2026, `patches/@convex-dev%2Fbetter-auth@0.12.5.patch`
alterou `dist/react/index.d.ts`, `dist/react/index.js`,
`src/component/schema.ts` e `dist/component/schema.js` do componente, com
Better Auth fixado em 1.6.33:

- **Tipos do cliente React.** A 0.12.5 declarava as opções do cliente React
  com um tipo de plugin, e a inferência de sessão resultava em `never`.
- **Token do provider React por sessão.** O hook que o
  `ConvexBetterAuthProvider` entrega ao Convex era memoizado uma vez e
  guardava o `initialToken` do primeiro render: uma aba seguia autenticada no
  Convex depois que a sessão acabava em outra aba (#250). O patch trouxe o
  hook da 0.13.0, que guarda o token em ref, associado ao `sessionId` do JWT.
- **Índice `rateLimit.lastRequest`**, usado pela rotina de limpeza descrita em
  [OBSERVABILITY.md](../docs/plataforma/OBSERVABILITY.md).

Base: [issue upstream #420](https://github.com/get-convex/better-auth/issues/420)
e [correção proposta #396](https://github.com/get-convex/better-auth/pull/396).

Como decidido na #142, o patch saiu na migração para Better Auth 1.7: Better
Auth 1.7.30 com o componente 0.13.1, que publica as três correções (o tipo
`AuthClient` passou a ser estrutural, o token do provider fica por sessão e o
índice `lastRequest` está em `src` e `dist`). Provas da retirada:
`bun run build` sem casts no aplicativo,
`apps/console/src/session/auth.test.tsx`, que abre o provider com o token
antecipado, simula a saída em outra aba e falha com o hook antigo, e os testes
de autenticação da plataforma.

## Arquivos guardados por actions no convex-test (retirado)

De 03/11/2026 a 09/12/2026, `patches/convex-test@0.0.60.patch` corrigiu
`writeToDatabase`, de `dist/index.js`: a 0.0.60 gravava o arquivo que uma
action guardava na transação de outra função que segurasse a trava, e a
gravação falhava com `Write outside of transaction`. A 0.0.69 publicou
correção equivalente (o próprio contexto decide se está numa transação), e a
proposta [convex/convex-test#189](https://github.com/convex/convex-test/pull/189)
foi fechada por isso.

A mesma 0.0.69 passou a fixar `Date.now()` no início de cada transação, sem
deixá-lo atrás do último commit, como o Convex real, e 99 testes da plataforma
quebraram. Em 09/12/2026 (#450), os testes passaram a andar só para frente no
relógio e a conferir instantes exatos depois de avançá-lo ou contra o valor
gravado ([testes.md](../docs/desenvolvimento/testes.md#esperar-trabalho-assíncrono)).
Na mesma PR, `convex-test` subiu para a 0.0.76 sem patch.
`platform/convex/convexTestStorage.test.ts` continua provando a gravação da
action concorrente.

## Revisão a cada atualização

Revisado em 21/10/2026 (#294): os três patches de então continuavam necessários. Nenhum
deles sai, nem uma dependência muda de versão, só para reduzir linhas. Bun
amarra cada patch à versão exata em `patchedDependencies`; subir a versão de um
desses pacotes exige portar o patch, retirá-lo com equivalente comprovado ou
manter a versão.

Em 09/11/2026 (#142), o patch do Workpool saiu: a 0.4.13 publica a mesma
correção de `src/component/shared.ts` (get-convex/workpool#242). Na mesma
data, o rate-limiter deixou de ser patch: o código, com as mudanças, foi para
[packages/convex-rate-limiter](../packages/convex-rate-limiter/README.md),
que também guarda as regras de mudança e rollback dos contadores.

Em 10/12/2026, o patch do Better Auth saiu com a migração para a 1.7
([Better Auth (retirado)](#better-auth-retirado)). O índice
`rateLimit.lastRequest` continua no schema publicado, agora pelo próprio
componente: a rotina de limpeza o consulta, e ele nunca pode sumir enquanto
ela depender dele.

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

`convex-helpers` fica fixado em versão exata (`0.1.139`) em `apps/console`,
`platform` e no override da raiz
([DEPENDENCIAS.md](../docs/DEPENDENCIAS.md#correções-de-segurança)). Ao atualizar, `bun run platform:check` confere os nomes e tipos, e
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
