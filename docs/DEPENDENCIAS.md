# Dependências

## Versões nos manifests

Toda dependência externa direta dos `package.json` da raiz, de `apps/*`, de
`platform` e de `packages/*` declara a versão exata que o `bun.lock` resolve,
sem `^` nem `~`, salvo exceção registrada abaixo. A regra vale para
`dependencies`, `devDependencies` e `overrides`; `workspace:*` e aliases
`npm:` com versão exata seguem como estão.

Exata sem exceção:

- criptografia e assinatura: `xml-crypto`, `node-forge`;
- parsing e geração fiscal: `fast-xml-parser`, `libxml2-wasm`,
  `@xmldom/xmldom`, `pdf-lib`;
- `convex` e os componentes `@convex-dev/*`.

Nesses pacotes, um minor novo pode mudar assinatura, canonicalização,
validação de XML, DANFE, DANFSe ou o runtime do backend. Ele entra por uma
mudança própria, com lockfile, patches e inventário revisados juntos,
conforme a skill `dependency-maintenance`.

Nas demais dependências, `~` ou `^` só entram com justificativa escrita
nesta seção, ao lado do nome do pacote: o que a faixa resolve e por que a
versão exata não serve. Hoje não há exceção.

Ao adicionar uma dependência, salve a versão exata:

```sh
bunx vp add --save-exact <pacote>
```

Ao atualizar, edite a versão no manifest e rode `bunx vp install`; confira
no diff do `bun.lock` que só mudaram os pacotes pretendidos. O Dependabot
abre PRs apenas de GitHub Actions; atualização de npm não passa por ele.

## Quem declara cada dependência

Cada workspace declara no próprio `package.json` todo pacote que o código
de execução dele importa: `platform` declara o que roda no Convex,
`apps/console` e `apps/docs` o que entra no site, cada `packages/*` o
que o pacote publicado leva. Testes, configurações de build e jornadas e2e
dos workspaces usam o tooling da raiz (`vite-plus`, `convex-test`,
`@testing-library/*`, `@axe-core/playwright` e afins).

A raiz não tem `dependencies`. O `devDependencies` dela traz só esse
tooling e os pacotes que o código da própria raiz usa: `scripts/`,
`tests/`, `tooling/`, `deploy/`, `examples/` e `.github/scripts/`.
Entre eles, `convex` sustenta os backups (`convex/values`) e o CLI que
`scripts/deploy/deploy-platform.mjs` executa a partir do `node_modules` da
raiz; `node-forge` e `xml-crypto` servem ao gerador do corpus e aos
helpers de teste; `fast-xml-parser` ao teste do corpus; `react` e
`react-dom` ao teste do site público.

O Bun instala o que a raiz declara num `node_modules` que todo workspace
enxerga, e o knip trata a raiz como fonte de qualquer workspace. Por isso um
import que só a raiz declara passa na instalação, nos testes e no knip, e
some quando o workspace é instalado sozinho. O teste
`scripts/build/workspace-manifests.test.ts` reprova um `dependencies` na
raiz e um pacote que o código de execução da `platform` importa sem
declarar; os pacotes de `packages/*` passam por `ci:boundaries`. O mesmo
pacote pode aparecer em mais de um manifest, sempre na mesma versão exata.

`babel-plugin-react-compiler` fica no `devDependencies` da raiz: só a
configuração do Vite+ o carrega (`apps/console/react-compiler.ts`), no build e
nos testes do console, e nada dele vai para o bundle. Com React 19 o código
compilado usa `react/compiler-runtime`, que já vem no `react`, sem pacote de
runtime. Ele entrou na #166 para memorizar o console sem `useMemo` e
`useCallback` à mão; a 1.0.0 é a primeira estável. Subir a versão pede repetir
a lista do que o compilador pula e a suíte do console.

## Patches e componentes modificados

Hoje nenhum pacote roda com patch. Quando um entrar, pelo
`patchedDependencies` da raiz, [patches/README.md](../patches/README.md)
registra o motivo, a prova antes de retirá-lo e a próxima revisão, e guarda o
histórico dos que saíram. Um patch amarra o pacote à versão exata do
manifest; subir essa versão exige portar o patch ou retirá-lo com equivalente
comprovado.

O rate-limiter da plataforma não é patch: é o pacote do workspace
[packages/convex-rate-limiter](../packages/convex-rate-limiter/README.md),
derivado do `@convex-dev/rate-limiter` 0.3.2, com código, testes e versão
próprios. As decisões de 09/11/2026 sobre cada patch estão na #142.

## Duas versões do TypeScript

A raiz instala o TypeScript duas vezes, e as duas têm uso:

- `typescript-7`, alias `npm:` do `typescript@7.0.2`, é o compilador nativo,
  cerca de quatro vezes mais rápido que o 6.0. Confere os tipos da plataforma,
  dos pacotes e do console por `scripts/build/typecheck.mjs` (`build`,
  `platform:check` e o `check` dos workspaces) e lista os
  arquivos de cada projeto em `scripts/ci/check-changed.mjs`.
- `typescript` 6.0 é o `tsc` do editor, das builds que emitem código
  (pacotes fiscais, contratos e declarações do SDK), de `xml:check`, do
  `check` de `fiscal-nfe` e `fiscal-nfse` e das provas de consumidor do SDK e
  da distribuição. É também a API de compilador estável dos scripts e testes
  que leem o código com `import ts from "typescript"` (fronteiras de pacotes,
  inventário de licenças, camadas do backend); o 7 só traz uma API instável,
  em `typescript/unstable/*`.

O lint com tipos do `vp check` não usa nenhuma das duas: usa o `tsrs`, que vem com o
Vite+ ([ci.md](desenvolvimento/ci.md#tipos)).

Nenhuma das duas sai por ora: tirar o 6.0 quebra as builds e as provas que
leem o código, que dependem da API estável; tirar o 7 só deixa as checagens
mais lentas. [ci.md](desenvolvimento/ci.md#tipos) descreve o uso de cada uma no
CI.

## Correções de segurança

O projeto instala e audita com Bun 1.4.0, selecionado pelo Vite+:

```sh
bunx vp install --frozen-lockfile
bunx vp exec bun audit
```

Em 09/09/2026, Clerk React foi atualizado de 5.61.3 para 5.61.9, na mesma
versão principal, para corrigir
[GHSA-w24r-5266-9c3c](https://github.com/advisories/GHSA-w24r-5266-9c3c).
Clerk atendia somente ao backoffice legado, que usava allowlist de e-mail no
servidor e não os predicados combinados afetados pelo advisory. Com a
aposentadoria do backoffice na #345, `@clerk/clerk-react` deixou de ser
dependência direta; o lock ainda o registra como peer opcional do `convex`. A
plataforma usa Better Auth.

Em 10/12/2026, Better Auth subiu de 1.6.33 para 1.7.30 e
`@convex-dev/better-auth` de 0.12.5 para 0.13.1, que exige
`better-auth >=1.7.25 <1.8`. A linha 1.7 corrige os avisos da 1.6 nos plugins
de magic link, OAuth proxy e device authorization, que a plataforma não liga
(`platform/convex/auth.ts` usa só `convex`, `crossDomain` e `emailOTP`). O
schema do componente 0.13.1 deixa de declarar as tabelas `oauthApplication`,
`oauthAccessToken` e `oauthConsent`, do plugin de provedor OAuth, que a
plataforma nunca ligou. O patch do componente saiu na mesma mudança
(#142).

Na mesma data, `overrides.ws = "8.23.2"` passou a valer para todo o
repositório. `convex` 1.49.0 e o Miniflare do Wrangler fixam `ws` 8.21.0, e o
`@vitest/browser` resolvia 8.22.1; a 8.23.0 corrige
[GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr). O
`ws` só roda em Node (CLI do Convex, Miniflare, Vitest em navegador); o
console usa o WebSocket do navegador. Retire o override quando `convex`,
Miniflare e Vitest resolverem 8.23.0 ou mais novo, repetindo a auditoria.

Em 18/12/2026, `overrides.convex-helpers = "0.1.139"` tirou do lock a segunda
cópia, 0.1.128, que `@convex-dev/aggregate` fixa até a 0.4.1 e que fica na
faixa do aviso de RLS corrigido na 0.1.132. O componente declara a dependência
sem importá-la em `src` nem em `dist`, e o `@convex-dev/batch-worker` dele já
resolvia a 0.1.139. Retire o override quando o `aggregate` declarar 0.1.139 ou
mais novo. Ao atualizar `convex-helpers`, o override sobe junto com os
manifests: ele vence o manifest e deixaria o lock na versão antiga sem erro
(prova: `scripts/build/workspace-manifests.test.ts` › "override de pacote
declarado num workspace usa a mesma versão do manifest").

Fica um aviso conhecido: o Miniflare do Wrangler 4.152.0 fixa `undici`
7.29.1, abaixo da 7.30.1 corrigida. Ele só atende ao simulador local do
Worker e ao dry-run do CI, sem chegar ao Worker publicado nem ao Convex; a
correção vem na próxima atualização do Wrangler, cujo Miniflare já resolve
`undici` 8.

O override de sharp entrou quando Wrangler 4.130.0 trazia Miniflare
5.20260908.0-alpha, que fixava sharp 0.35.2; a versão 0.35.4 aplicava a
correção de
[GHSA-rgj7-g3m4-5g8c](https://github.com/advisories/GHSA-rgj7-g3m4-5g8c)
na mesma linha de patches. Hoje Wrangler 4.147.0 traz Miniflare
5.20261001.0-alpha, que fixa sharp 0.35.4, e `overrides.sharp = "0.35.5"`.
Sharp pertence ao tooling de desenvolvimento; a aplicação não oferece
processamento HEIF.

O CI executa `.github/scripts/check-tooling.mjs`, que resolve a dependência
pela cadeia Wrangler → Miniflare → sharp e transforma uma imagem pela
binding Images do simulador. Isso verifica a compatibilidade do override
no caminho que usa a biblioteca nativa, além do dry-run do Wrangler.
A condição de segurança já foi cumprida: o Miniflare atual fixa a versão
corrigida 0.35.4. O override fica porque removê-lo rebaixaria sharp para
0.35.4 sem ganho; retire-o na próxima atualização do Wrangler em que o
Miniflare resolver sharp 0.35.5 ou mais novo, repetindo esse teste e a
auditoria.

Os testes de integração Clerk e de autorização do backoffice saíram com ele
na #345.
