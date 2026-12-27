# Regras de lint do projeto

Referência das regras do plugin oxlint `freecorps`, que transformam regras do
[AGENTS.md](../../AGENTS.md) em verificação mecânica. O plugin fica em
`tooling/oxlint-plugin-freecorps/`, com uma regra por arquivo em `rules/` e o
teste de cada uma ao lado. `vite.config.ts` o registra em `lint.jsPlugins` e
define o escopo de cada regra em `lint.rules` e `lint.overrides`. As regras
rodam em `vp lint` e `vp check`, portanto em `ci:check` do grafo `validate`.

Os plugins JS do oxlint recebem a AST sem informação de tipos. Por isso os
critérios abaixo reconhecem valores e chamadas pelo nome e pela forma do
código, não pelo tipo TypeScript.

| Regra                                                                                     | Protege                                                    | Escopo                                       |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------- |
| [`no-float-fiscal-values`](#no-float-fiscal-values)                                       | AGENTS.md §3, decimal exato                                | Todo arquivo, exceto `packages/fiscal-core/` |
| [`require-access-helper-in-convex-functions`](#require-access-helper-in-convex-functions) | AGENTS.md §1 e §4, servidor confere o acesso               | `platform/convex/`                           |
| [`require-convex-error-in-public-functions`](#require-convex-error-in-public-functions)   | Recusa pública com código (#148)                           | `platform/convex/`, exceto `lib/`            |
| [`no-process-env`](#no-process-env)                                                       | AGENTS.md §5, o ambiente passa pelo perfil                 | `platform/convex/`, exceto `environment.ts`  |
| [`no-wall-clock-in-tests`](#no-wall-clock-in-tests)                                       | [ci.md](ci.md#isolamento), relógio nos testes              | `*.test.*`, exceto benchmarks                |
| [`no-find-by-timeout`](#no-find-by-timeout)                                               | [testes.md](testes.md#esperar-trabalho-assíncrono), a tela | `*.test.*`                                   |
| [`no-bare-rejects-throw`](#no-bare-rejects-throw)                                         | [testes.md](testes.md), a recusa que o teste prova         | `*.test.*`                                   |
| [`require-suppression-reason`](#require-suppression-reason)                               | Toda supressão diz por quê                                 | Todo arquivo                                 |
| [`require-disposable-render`](#require-disposable-render)                                 | [testes.md](testes.md#jsdom-ou-navegador), tela desmontada | `*.browser.test.*`                           |
| [`no-unreasoned-state-sync`](#no-unreasoned-state-sync)                                   | [frontend.md](frontend.md#efeitos), efeito com motivo      | `apps/console/src/`                          |
| [`no-fetch-redirect-error`](#no-fetch-redirect-error)                                     | `fetch` aceito pelo workerd                                | Worker do console e `packages/sdk/src/`      |

Desligar uma dessas regras numa linha exige motivo, como qualquer supressão:
`// oxlint-disable-next-line freecorps/<regra> -- <motivo>`.

## no-float-fiscal-values

Valor fiscal é texto decimal exato e só se calcula com `decimal`, `quantize`,
`add` e `multiply` de `@freecorps/fiscal-core`. A regra reprova, fora de
`packages/fiscal-core/`:

- `Number(v)`, `parseFloat(v)`, `parseInt(v)`, `Number.parseFloat(v)`,
  `Number.parseInt(v)` e `Math.*(v)`;
- `v.toFixed()` e `v.toPrecision()`;
- `+v` e `-v` unários;
- `+`, `-`, `*`, `/`, `%`, `**` e as atribuições compostas com `v` de um dos
  lados. `+` com literal de texto ou template é concatenação e passa.

`v` é um valor fiscal quando o nome bate com um destes critérios:

| Critério                                         | Nomes                                                                                                                                                                                          |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tag de valor da NF-e/NFS-e, em qualquer contexto | `v` seguido de radical fiscal: `vNF`, `vProd`, `vBC`, `vICMS`, `vIPI`, `vPIS`, `vCOFINS`, `vISS`, `vFCP`, `vST`, `vFrete`, `vDesc`, `vUnCom`, `vServ`, `vLiq`, `vTotTrib` e afins              |
| Alíquota, em qualquer contexto                   | `pICMS`, `pIPI`, `pPIS`, `pCOFINS`, `pISS`, `pFCP`, `pMVA`, `pRed…`, `pCredSN`                                                                                                                 |
| Quantidade, em qualquer contexto                 | `qCom`, `qTrib`                                                                                                                                                                                |
| Campo do contrato, em qualquer contexto          | `unitPrice`, `tributaryUnitPrice`, `tributaryQuantity`, `brlAmount`, `serviceBrl`, `issRate`                                                                                                   |
| Nome genérico dentro de contêiner fiscal         | `value`, `total`, `amount`, `quantity`, `rate` como propriedade de `amount`, `payload`, `tax`, `taxes`, `totals`, `item`, `items[i]`, `service`, `conversion`, `values[i]` ou `declaredTotals` |

O contêiner evita confundir `event.total` de um upload, o `rate` de um limite
de requisições ou um contador `total`. Valores do Stripe em centavos inteiros
(`amount_due`, `unit_amount`) já chegam como número e não batem com os nomes.

Limites: a regra não segue o valor por variáveis intermediárias
(`const x = doc.vNF; Number(x)` passa) e não vê comparações (`a.vNF > b.vNF`).

## require-access-helper-in-convex-functions

Toda função pública de `platform/convex/` (`query`, `mutation`, `action`,
`httpAction` e `observedAction`, inclusive o `httpAction` registrado direto
em `http.route`) confere o acesso antes de tocar em dado. Funções internas
(`internalQuery`, `internalMutation`, `internalAction`) ficam de fora: só o
servidor as chama, e quem chama já conferiu.

- **Checagem** é uma chamada a uma função de `checks` ou `wrappers` em
  `tooling/oxlint-plugin-freecorps/access-helpers.mjs`, importada ou do próprio
  módulo, ou a uma função interna que confere primeiro (veja
  [Delegação](#delegação)). `requireUser` prova só a sessão: pode vir antes da
  checagem, mas não conta como ela. A função que só precisa dele leva o
  marcador `sem-tenant` (veja [Exceções](#exceções)).
- **Caminhos:** a regra segue os ramos de `if` e `?:`. Depois deles, só conta a
  checagem feita em todos os ramos que seguem adiante; um ramo que sai da
  função (`return`, `throw`) não precisa conferir. O `try` e o `catch` contam
  como dois ramos: a checagem no `try` só vale depois dele quando o `catch` sai
  da função. Uma checagem no lado direito de `&&`, `||`, `??` ou `||=`, num
  `case`, num laço ou numa função aninhada (callback de `map`, por exemplo)
  pode não rodar, e não vale para o que vem depois; nem a que tem a recusa
  tratada por `.catch(...)` ou pelo segundo argumento de `.then(...)`. Dentro
  do próprio ramo, ela vale até o fim dele.
- **Contexto** é o primeiro parâmetro do handler, inteiro (`ctx`) ou
  desestruturado (`{ db }`, `{ runQuery: run }`); uma forma que a regra não lê,
  como padrão aninhado, reprova.
- **Toque em dado** é `ctx.db.query/insert/patch/replace/delete`,
  `ctx.db.system`, `ctx.runQuery/runMutation/runAction`, `ctx.scheduler`,
  `ctx.storage` ou qualquer função importada que receba `ctx`.
- **Carrega e confere:** `ctx.db.get` antes da checagem é aceito, desde que a
  checagem venha antes de qualquer outro toque em dado. É o padrão do
  [AGENTS.md](../../AGENTS.md) §1: o servidor carrega o registro e confere quem
  pode agir sobre ele. Um `ctx.db.get` sem checagem depois reprova. A regra não
  vê se a recusa de um id que existe difere da de um inexistente: quem carrega
  pelo id chama `requireUser` antes de carregar e recusa quem é de fora com
  `outsider: "NOT_FOUND"`, ou chama `requireInsider` antes de qualquer outra
  checagem, e a varredura de
  `platform/convex/publicSurface.test.ts` compara as duas respostas, menos nas
  funções de `unreachedFromA`, que os dados gerados não alcançam: essas pedem o
  teste do domínio.
- A regra segue as funções locais do arquivo, inclusive as guardadas num
  objeto (`selectors.x(ctx)`), com o `ctx` repassado.

### Helpers de acesso

`access-helpers.mjs` classifica cada função exportada dos `lib/*Access.ts`:

- `checks` conferem quem chama sobre o tenant, como `requireMembership`,
  `requireCompany`, `memberAccess`, `keyAccess` e `webhookAccess`, e recusam
  lançando.
- `sessions` provam só a sessão e o e-mail verificado: `requireUser`.
- `utilities` não conferem: auditoria, resumo, leitura sem checagem
  (`findMembership`, `findCompany`, `projectGrant`), gates de ambiente
  (`environmentServed`) e o que responde verdadeiro ou falso
  (`endpointAllowed`), que não recusa nada quando a resposta é ignorada.

`access-helpers.test.ts` reprova uma função nova de um `*Access.ts` sem
classificação. `wrappers` são funções fora dos `*Access.ts` que conferem antes
de ler, como `documentAccess` e `issuanceAccess`. Ao lintar o módulo de um
wrapper, a regra confere que ele chama uma checagem antes de tocar em dado.

### Delegação

Uma action que chama `ctx.runQuery`, `ctx.runMutation` ou `ctx.runAction` com
`internal.<módulo>.<fn>` confere o acesso quando `fn` confere antes de tocar em
dado:

- `fn` do mesmo arquivo: a regra lê o handler ali mesmo;
- `fn` de outro módulo: precisa estar em `delegates` de `access-helpers.mjs`.
  Ao lintar o módulo de `fn`, a regra confere que o handler chama uma checagem
  antes do primeiro toque em dado e reprova a entrada que não existe. Tirar o
  helper do destino, ou movê-lo para um ramo, reprova ali.

Uma interna de outro módulo fora de `delegates` é toque em dado.

### Exceções

Uma função pública que não passa pela checagem leva, logo acima do export:

```ts
// freecorps-access: <categoria> — <motivo com 10+ caracteres>
```

| Categoria    | Quando usar                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sem-tenant` | Parte só da sessão ou da conta de quem chama: sem dado de organização (`account:profile`, `/health`), ou só das organizações em que a própria função confere a participação (`organizations:listMine`) |
| `ticket`     | Rota HTTP autorizada por um ticket emitido depois da checagem (downloads, upload)                                                                                                                      |
| `assinatura` | Webhook recebido, autenticado pela assinatura do remetente antes de qualquer efeito                                                                                                                    |

Categoria desconhecida ou motivo curto reprova. Um marcador numa função que
já confere o acesso também reprova, para que a lista de exceções não envelheça.

Limites: a regra lê um arquivo por vez; o que atravessa arquivos passa pelas
listas de `access-helpers.mjs`, conferidas no módulo de cada função. Classificar
um helper em `checks` é decisão da revisão: a regra não confere se ele recusa
lançando, nem se a função marcada cumpre o motivo que escreveu. Ela não
correlaciona condições: duas checagens sob `if (a)` e `if (!a)` separados não
somam. O encadeamento opcional (`a?.b(check(ctx))`) não conta como ramo. Um `return` antecipado sem checagem não é conferido, nem o que ele
devolve de um `ctx.db.get` anterior. O teste de cada domínio,
`platform/convex/publicSurface.test.ts` e
`platform/convex/httpSurface.test.ts` continuam provando o comportamento; o
último também confere que a classe de credencial de cada rota HTTP bate com o
marcador do handler.

## require-convex-error-in-public-functions

Função pública recusa com `ConvexError({ code })`, em geral por `deny(code)`
de `lib/organizationAccess.ts`. Um `Error` puro chega ao console sem código,
e a tela mostra o texto genérico da área; na REST, `jsonRoute` o transforma em
`503 UNAVAILABLE` retentável (#148).

A regra reprova `throw new X(...)`, e `throw X(...)` quando o nome termina em
`Error`, com `X` diferente de `ConvexError`, dentro:

- do handler de `query`, `mutation`, `action` ou `httpAction` importados de
  `_generated/server`, e de `observedAction` ou `jsonRoute` importados de
  `lib/externalHttp`, inclusive em callbacks aninhados (`rows.map(...)`). Uma
  função local com um desses nomes não conta;
- de uma função local do mesmo arquivo que o handler chama ou passa como
  callback, seguida transitivamente, também a guardada num objeto do módulo
  (`helpers.check()`).

Ficam de fora:

- funções internas (`internalQuery`, `internalMutation`, `internalAction`) e
  helpers locais que nenhum handler público alcança;
- `platform/convex/lib/**`;
- o relançamento de um valor (`throw error`);
- o `throw` dentro de um `try` cujo `catch` só converte, como o cursor
  inválido convertido em `deny("INVALID_CURSOR")`. Qualquer `throw` ou
  `Promise.reject(...)` no `catch` que não seja `ConvexError`, `deny(...)` ou
  classe de `allowedErrors` (`throw error`, `throw wrap(error)`) devolve o
  `try` à regra. O `throw` do próprio `catch` e do `finally` sempre conta;
- as classes de `allowedErrors`, opção da regra em `vite.config.ts`. Hoje só
  `StripeApiError`, convertida em `BILLING_UNAVAILABLE` pelo `stripe()` de
  `billing.ts` e pelo `catch` do próprio `checkout`. A folga vale para todo
  arquivo de `platform/convex/`: um `throw new StripeApiError` público novo,
  fora desses dois, passa sem aviso.

Um erro que nenhuma ação do usuário provoca leva, na linha (ou linhas) logo
acima da linha do `throw`:

```ts
// invariant: <motivo com 10+ caracteres>
```

Quando o `throw` é o ramo de um `if` em outra linha, o comentário pode ficar
logo acima do `if`.

Um `// invariant:` sem motivo também reprova.

Limites: a regra lê um arquivo por vez e não segue imports. Um `Error` lançado
em `lib/` ainda pode subir por um handler público; a revisão e o vocabulário de
`deny` cobrem esse caso. Ela também não confere se o `catch` converte o erro
antes de devolver, nem se uma função chamada dentro do `try` roda depois dele.

## no-wall-clock-in-tests

Teste não depende do relógio real. Num arquivo de teste sem
`vi.useFakeTimers`, `vi.setSystemTime` ou `usePlatformEnvironment`, reprovam:

- `Date.now()`, `performance.now()` e `new Date()` sem argumento;
- `setTimeout` e `setInterval` globais ou de `node:timers/promises`;
- o import de um helper de `tests/helpers/` que lê o relógio, direto ou por
  outro helper que ele importa. A regra lê o arquivo do helper, não a função
  importada: basta uma leitura nele.

Em qualquer arquivo de teste, reprova o loop de polling: `while`, `do`, `for`,
`for…of` ou `for…in` com `await` de uma espera (`sleep`, `delay`, timer ou
`new Promise((r) => setTimeout(r, n))`) dentro.

| Em vez de                              | Use                                                                        |
| -------------------------------------- | -------------------------------------------------------------------------- |
| Fixture relativa a `Date.now()`        | `vi.setSystemTime(<instante fixo>)` e `afterAll(() => vi.useRealTimers())` |
| Espera por tempo                       | `vi.useFakeTimers()` e `vi.advanceTimersByTime(...)`                       |
| Loop que espera um arquivo ou processo | `await vi.waitFor(() => expect(...), { timeout, interval })`               |
| Ceder a vez à fila de macrotasks       | `setImmediate` de `node:timers/promises`, que não depende do relógio       |
| Valor único                            | `randomUUID()`                                                             |

Sem timers falsos ligados, `vi.setSystemTime` fixa só o `Date` e mantém os
timers reais de React; `platformTest()` liga os do convex-test
([testes.md](testes.md#esperar-trabalho-assíncrono)). Escolha um instante longe de virada de
dia e de mês, como `2026-06-15T15:00:00Z` (meio-dia em São Paulo).

A detecção de timers falsos é por arquivo. `*.benchmark.test.ts` mede tempo de
propósito e fica de fora. A regra não segue `await import(...)` nem um módulo
fora de `tests/helpers/`. Um teste que mede tempo real inerente, como o
encerramento de um processo bloqueado, desliga a regra na linha com motivo.

## no-process-env

O backend lê o ambiente só por `platform/convex/environment.ts` (#130).
`requirePlatformEnvironment` valida o perfil e recusa uma combinação parcial ou
inválida; `deploymentSwitches` lê as chaves que também valem nas prévias de
prova e nos destinos de restauração, que não têm perfil
([arquitetura-backend.md](../plataforma/arquitetura-backend.md)). Fora dele, a
regra reprova `process.env` em qualquer forma: `process.env.X`,
`process.env[x]`, `process["env"]`, `globalThis.process.env`,
`const { env } = process`, `import { env } from "node:process"` e o `env`
gerado pelo Convex (`import { env } from "./_generated/server"`), que é o
próprio `process.env`. Os testes
(`*.test.ts`) ficam de fora, porque montam o ambiente com `vi.stubEnv`.

Um segredo lido na chamada fica onde é usado, e a linha diz por quê:
`// oxlint-disable-next-line freecorps/no-process-env -- <motivo>`. Hoje são as
chaves do cofre, a chave mestra dos webhooks, o Stripe, as credenciais do R2,
`BETTER_AUTH_SECRET`, a conferência do marcador das prévias de prova e as duas
provas locais descritas abaixo.

Duas provas locais importam o `env` gerado, também com a exceção marcada: a do
certificado lê a origem e a CA da prova, e a da restauração compara o snapshot
gerado das chaves do cofre com o atual. Limite: a regra não segue um import de
namespace (`import * as p from "node:process"; p.env`).

## require-suppression-reason

Em `apps/console/src`, a regra recusa a supressão de `exhaustive-deps`,
inclusive por uma diretiva que desliga todas as regras. Prefira dependências
primitivas ou estáveis. Quando só uma nova solicitação deve mover o foco,
`useFocusOnRequest` usa `useEffectEvent` para consultar os campos atuais.

Toda supressão diz por quê:

- `eslint-disable`, `eslint-disable-line`, `eslint-disable-next-line` e as
  variantes `oxlint-disable*` (o oxlint respeita as duas) terminam em
  `-- <motivo>`, com pelo menos 10 caracteres;
- `it`, `test`, `describe` ou `suite` com `.skip` ou `.todo` têm, logo acima,
  `// quarantine: #<issue> <motivo>`, com o número da issue que acompanha a
  quarentena.

`skipIf` e `runIf` ficam de fora: a condição já diz quando o teste não roda.
`worker-configuration.d.ts`, gerado pelo wrangler com `/* eslint-disable */`,
tem a regra desligada em `vite.config.ts`.

## no-find-by-timeout

Nos testes, `findBy*` e `findAllBy*` usam o prazo padrão. A regra reprova a
chamada com `timeout` num argumento objeto. Um prazo maior costuma esconder a
espera por outra coisa: duas vezes (b7fa8399 e #889) foi o código da rota,
compilado sob demanda, que sob a suíte inteira no CI passou dos 5 s e derrubou
o `Validate`. Aguarde essa carga antes de procurar a tela: `await
router.navigate(...)` ou `await router.load()` dentro de `act`, ou
`router.loadRouteChunk` de cada rota no nível do módulo, cuja coleta não tem
prazo. Efeito de outro processo espera com `vi.waitFor` e prazo próprio, fora
da regra.

## no-bare-rejects-throw

`rejects.toThrow()` sem argumento passa com qualquer erro: um validator, um
argumento errado, outra recusa que veio antes. O teste de acesso negado segue
verde depois que a recusa deixa de existir. A regra reprova `rejects.toThrow()` e
`rejects.toThrowError()` vazios; afirme o código (`"ACCESS_DENIED"`) ou, no erro
sem código, um trecho da mensagem. Quando a mesma asserção roda para vários
casos, cada caso leva o código dele.

O código diz de qual checagem veio a recusa. Papel sem permissão se prova com a
empresa já concedida (`SCOPE_DENIED`): sem a concessão, a resposta é
`NOT_FOUND`, e o papel nem chega a ser conferido.

Limites: `expect(() => f()).toThrow()`, de chamada síncrona, fica de fora, e a
regra não confere se o texto afirmado é específico.

## require-disposable-render

Nos testes de navegador (`*.browser.test.ts(x)`), toda chamada `render(...)` é
`await using <nome> = await render(...)`. O `render` de
`apps/console/test/render.tsx` devolve um `AsyncDisposable`; com `await using`,
a tela desmonta ao fim do bloco mesmo quando uma asserção falha, e a página
não leva a tela de um teste para o seguinte. Reprovam `render(...)` solto,
`const`, `let` ou `using` com o resultado, e `await using` sem o `await` da
chamada, que receberia a promise, sem `Symbol.asyncDispose`.

A regra reconhece a chamada pelo nome: `root.render(...)`, um método de outro
objeto, e funções como `renderShell` ficam de fora. Para montar a tela duas
vezes no mesmo teste, feche a primeira num bloco `{ }`. A regra não vê onde o
bloco termina: `await using` dentro de um `beforeEach` ou de um helper desmonta
a tela quando ele retorna, antes do teste; monte no próprio teste.

## no-unreasoned-state-sync

Em `apps/console/src/`, um `useEffect` ou `useLayoutEffect` que só grava
estado tem, logo acima, `// sync: <motivo>`, com pelo menos 10 caracteres,
dizendo com o que de fora do React ele sincroniza. Um motivo que começa com
`TODO` não vale. Efeito assim costuma copiar uma prop ou uma consulta para o
estado, ou reagir a uma mudança que um handler já conhece; o caminho é
calcular no render ou gravar no handler ([frontend.md](frontend.md#efeitos)).

"Só grava estado" é um corpo feito apenas de chamadas a setters, de `if` e
`else` com apenas isso e de `return;`, com pelo menos um setter. Setter é o
segundo nome de `const [x, setX] = useState(...)` ou de `useReducer` no
arquivo, ou qualquer identificador `setAlgo`, o que cobre o setter recebido
por prop; `setTimeout`, `setInterval` e `setImmediate` não contam. Declarar variável, ler o DOM, assinar um evento ou chamar outra
função tira o efeito da regra: ela não tenta adivinhar a intenção desses.

Ao ser ligada (#166), a regra achou três efeitos no console, todos cópias de
valor para o estado; os três viraram cálculo no render na mesma PR, sem lista
de exceções.

## no-fetch-redirect-error

O workerd recusa `fetch` com `redirect: "error"` sem a flag de compatibilidade
`fetch_redirect_error`, com um `TypeError` antes de abrir a conexão. Os fakes
de `fetch` dos testes aceitam o modo, então o defeito só aparece em produção:
derrubou o Worker de e-mail, o SDK no Workers (#472) e a página de status com
o disparo do monitor (#975). Use `redirect: "manual"` e trate o 3xx como
falha, como o `api-proxy.ts` e o SDK fazem.

A regra reprova a propriedade `redirect` com o texto `"error"`, num objeto ou
numa atribuição. Vale no Worker do console (os arquivos da raiz de
`apps/console/`; `src/` roda no navegador, que aceita o modo) e em
`packages/sdk/src/`. Os scripts e o Convex não rodam no workerd e seguem com
`"error"`. Limite: a regra não segue o valor por variável
(`const mode = "error"; fetch(url, { redirect: mode })` passa).

## Ciclo de imports no backend

Além do plugin `freecorps`, `vite.config.ts` liga a regra nativa
`import/no-cycle` em `platform/convex/`. Ela reprova um ciclo de imports de
valor entre módulos do backend; `import type` some na compilação e não conta.
Num ciclo, a ordem de carga decide se um módulo lê o export do outro já
inicializado ou `undefined`. O plugin `import` fica em `lint.plugins`, ao lado
dos quatro padrão do Oxlint, porque só ali ele monta o grafo de módulos: ligado
só no override, a regra não dispara. As duas regras que o plugin liga por
padrão, `import/default` e `import/namespace`, repetem o typecheck e ficam
desligadas em `lint.rules`.

`ignoreTypes` também ignora `import { type X } from`, que com
`verbatimModuleSyntax` ainda carrega o módulo. Por isso o mesmo override liga
`typescript/no-import-type-side-effects`: quando todos os nomes importados são
tipos, o import se escreve `import type`.

Para quebrar um ciclo, mova a função que puxa a dependência de volta para um
módulo do domínio que importa os dois lados. `createCompany` saiu de
`lib/companyAccess.ts` para `lib/companyCore.ts` por esse motivo: o consumo de
cota em `lib/planCore.ts` chegava de volta aos helpers de acesso (#112).

## Ambiente base nas telas

A regra nativa `no-restricted-imports` recusa em `apps/console/src/` o import de
`useBaseEnvironment`, o ambiente do deployment, que no site é sempre o Sandbox.
A tela que o usava sem querer mostrava ou gravava no Sandbox com Produção
escolhida na lateral (#1520). O ambiente da tela vem do escopo de
`CompanyContext` ou de `useScreenEnvironment` ([frontend.md](frontend.md)).

Quem precisa do ambiente base entra na lista do override em `vite.config.ts`,
com o motivo ou o número da issue que vai tirá-lo de lá. Limite: a regra não vê
`"sandbox"` escrito à mão nem o ambiente do deployment que uma consulta devolve,
como `consoleHome.summary` e `project.deploymentEnvironment`.

## Adicionar uma regra

1. Crie `tooling/oxlint-plugin-freecorps/rules/<regra>.mjs` com `defineRule`
   de `vite-plus/lint/plugins` e `docs.url` apontando para a seção dela aqui.
2. Escreva `<regra>.test.ts` ao lado, com o `RuleTester` de
   `vite-plus/lint/plugins-dev`, casos válidos e inválidos.
3. Registre a regra em `index.mjs` e ligue-a em `vite.config.ts`, com
   `overrides` quando o escopo não for o repositório inteiro.
4. Rode `vp lint` no repositório inteiro antes de corrigir o código: se a regra
   gera falsos positivos, ajuste a regra.
5. Documente a regra aqui, com linha na tabela e seção própria, e troque a
   prosa correspondente do AGENTS.md pela marca de prova com o nome dela
   ([Regra com prova citada](../README.md#regra-com-prova-citada)).
   `scripts/repo/docs-claims.test.ts` reprova regra do plugin sem linha ou
   seção aqui, e linha da tabela sem regra no plugin.
