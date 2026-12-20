# Código do painel dividido por rota (#566)

Medição de 10/12/2026 sobre a base `a384b5a` ("antes") e a branch da #566
("depois"), no worktree local. A `main` recebeu depois a #609 e a #613, que não mudam os chunks do painel: o `main.js` e o `console-shared.js` medidos pelo orçamento ficaram com os mesmos bytes.

## Como foi medido

- **Bytes por rota.** `build.mjs` compila o console como `ci:budget` (URLs
  da validação, SHA fixo em zeros) e grava o manifesto do Vite.
  `route-bytes.mjs` soma, para cada rota, o fechamento estático (`imports` e
  `css` do manifesto) do que a carga a frio pede: o `console.html`, os
  imports dinâmicos do `console-entry.ts` para aquele endereço e o componente
  preguiçoso de cada rota casada. Cada arquivo é comprimido em separado, com
  brotli 11 e gzip 9. As rotas de cada revisão estão em `rotas-antes.json` e
  `rotas-depois.json`.

  ```bash
  node docs/v1.0/evidence/566/build.mjs . "$TEMP/depois"
  node docs/v1.0/evidence/566/route-bytes.mjs "$TEMP/depois" docs/v1.0/evidence/566/rotas-depois.json
  ```

- **Navegação.** `bun run bench:navigation` (`apps/console/e2e/navigation-bench.mjs`)
  contra o mesmo Convex local, com os cenários `cold`, `tour`, `hover`,
  `companies` e `brand`, perfis sem latência e com 120 ms de RTT, 5 execuções
  medidas e 1 de aquecimento por revisão. O servidor estático do roteiro não
  comprime; os bytes de lá são os do arquivo, e a comparação vale entre as duas
  rodadas. O cenário `documents` ficou de fora: o filtro "Origem" está fechado
  num painel na `main` atual e o roteiro não o abre, nas duas revisões.

## Bytes de JS na carga a frio, por rota

| Rota                                          | JS antes (br) | JS depois (br) |     Δ br | JS antes (gzip) | JS depois (gzip) | arquivos antes/depois |
| --------------------------------------------- | ------------: | -------------: | -------: | --------------: | ---------------: | --------------------: |
| `/login`                                      |      165,7 KB |       152,1 KB | −13,5 KB |        192,4 KB |         177,4 KB |                   9/8 |
| `/signup`                                     |      168,5 KB |       154,9 KB | −13,6 KB |        195,5 KB |         180,5 KB |                  10/9 |
| `/console` (com o Início do redirecionamento) |      202,4 KB |       180,0 KB | −22,3 KB |        235,1 KB |         208,9 KB |                 13/14 |
| `/app`                                        |      202,4 KB |       165,8 KB | −36,6 KB |        235,1 KB |         192,7 KB |                 13/11 |
| `/app/:org` (Início)                          |      202,4 KB |       178,2 KB | −24,2 KB |        235,1 KB |         206,8 KB |                 13/13 |
| `/app/:org/documents`                         |      256,4 KB |       224,6 KB | −31,9 KB |        296,8 KB |         259,7 KB |                 17/16 |
| `/app/:org/companies`                         |      258,6 KB |       230,1 KB | −28,5 KB |        301,6 KB |         268,5 KB |                 16/16 |
| `/app/:org/issuances`                         |      234,4 KB |       205,4 KB | −28,9 KB |        272,3 KB |         238,6 KB |                 16/16 |
| `/app/:org/developer/:s`                      |      259,8 KB |       225,7 KB | −34,1 KB |        304,8 KB |         265,4 KB |                 17/15 |
| `/app/:org/settings/members`                  |      202,4 KB |       175,2 KB | −27,2 KB |        235,1 KB |         203,4 KB |                 13/13 |
| `/accept-invitation`                          |      202,4 KB |       167,2 KB | −35,2 KB |        235,1 KB |         194,3 KB |                 13/12 |
| `/termos`                                     |      189,3 KB |       175,7 KB | −13,6 KB |        220,3 KB |         205,3 KB |                 12/11 |

O CSS (`main.css`, 14,7 KB em brotli) é o mesmo em todas as rotas e não mudou.

**Documentos.** Antes, a página baixava `terms-of-use` (12,6 KB br),
`capture-terms` (3,0 KB) e o chunk de organizações inteiro (18,4 KB), com
Membros, Convites, Configurações, Encerramento, aceite de convite e Início.
Depois, baixa o layout da organização (3,9 KB) e o layout protegido com o
shell (10,5 KB); nenhum dos três vem junto. O `main` caiu de 70,0 KB para
56,5 KB br, sem o shell, a lateral e as páginas de `/console`.

**`/app`** só baixa o texto dos termos quando o servidor tem uma versão vigente
para a organização nova aceitar; a medição é a do caso sem versão.

**`/console`** redireciona para o Início da organização; antes e depois, o
`console-entry.ts` pede junto o código desse Início, e a linha da tabela o
inclui.

**`console-shared`** cresceu 1,3 KB br: `organization-forms.tsx` (mensagens de
erro e campos comuns das telas de organização) passou a ser usado por quatro
chunks e entrou nele pela regra de `minShareCount`, que a issue manteve. Os
demais módulos que entraram ali (`session-layout`, `auth-layout`,
`product-environment`) vieram do `main`, que toda rota também baixa. O
`total` de `budget.json` sobe porque mais arquivos comprimidos em separado
somam mais cabeçalhos; nenhuma rota baixa o total.

## HTML do painel

`console.html` passa a declarar, no build (`apps/console/console-preload.ts`):

```html
<link rel="preconnect" href="https://<deployment>.convex.cloud" />
<link rel="modulepreload" crossorigin href="/assets/rolldown-runtime-….js" />
<link rel="modulepreload" crossorigin href="/assets/console-shared-….js" />
<link rel="modulepreload" crossorigin href="/assets/useSearch-….js" />
<link rel="modulepreload" crossorigin href="/assets/useNavigate-….js" />
<link rel="modulepreload" crossorigin href="/assets/main-….js" />
<link rel="preload" as="style" crossorigin href="/assets/main-….css" />
```

O CSS vai como `preload`, e não como folha, para não bloquear a primeira
pintura ("Carregando o painel…"); o `crossorigin` acompanha a folha que o
helper do Vite insere, ou o navegador baixaria o arquivo duas vezes.

## Navegação

Mediana em ms, 5 execuções (A = antes, B = depois). Remontagem da lateral,
carregamento em tela cheia e assinaturas novas ficaram iguais em todas as
linhas; a tabela completa sai de `navigation-bench.mjs --report`. A primeira
tabela é a rodada mais estável, sobre a base `67f35c6`; a segunda repete a
comparação sobre `a384b5a`, com a revisão final, numa máquina mais carregada.

| Navegação                    | 0 ms A | 0 ms B | 120 ms A | 120 ms B |
| ---------------------------- | -----: | -----: | -------: | -------: |
| Carga a frio do Início       |    392 |    358 |    1.262 |    1.083 |
| Primeira visita, Empresas    |   30,2 |   30,5 |    133,1 |    133,7 |
| Primeira visita, Documentos  |   30,3 |   30,5 |    139,3 |    139,6 |
| Primeira visita, Emissões    |   30,4 |   30,9 |    130,9 |    131,3 |
| Primeira visita, Operação    |  116,8 |  116,1 |    249,3 |    233,2 |
| Primeira visita, Uso e plano |  114,6 |  114,6 |    359,7 |    348,3 |
| Lista → empresa              |   47,8 |   47,8 |    180,1 |    180,9 |
| Marca: `/app` → Início       |  247,2 |  214,8 |    596,1 |    581,2 |

Sobre `a384b5a`:

| Navegação                    | 0 ms A | 0 ms B | 120 ms A | 120 ms B |
| ---------------------------- | -----: | -----: | -------: | -------: |
| Carga a frio do Início       |    735 |    693 |    1.546 |    1.310 |
| Primeira visita, Empresas    |   48,6 |   28,8 |    165,8 |    145,8 |
| Primeira visita, Documentos  |   55,8 |   30,4 |    468,7 |    169,1 |
| Primeira visita, Emissões    |   29,5 |   27,4 |    146,2 |    145,4 |
| Primeira visita, Operação    |  199,1 |  152,4 |    481,2 |    314,3 |
| Primeira visita, Uso e plano |  245,0 |  208,6 |    576,5 |    459,1 |
| Lista → empresa              |   94,6 |   90,6 |    264,3 |    212,1 |
| Marca: `/app` → Início       |  329,2 |  411,9 |    711,6 |    546,0 |

Uma página cujo código demora mais de 150 ms mostra o esqueleto por no mínimo
300 ms (`defaultPendingMs` e `defaultPendingMinMs` do router): por isso as
primeiras visitas com 120 ms de RTT ficam perto de 140 ms ou perto de 470 ms,
nas duas revisões. Numa rodada isolada do tour, Empresas ficou em 145 ms
(antes, 133 ms): o depois baixa `capture-terms` nessa visita, que antes vinha
na carga a frio com os termos de uso, e a margem até os 150 ms diminuiu.

Na carga a frio, o JS transferido caiu de 249,2 KB para 218,3 KB (sem
compressão no servidor do roteiro: 843,6 KB para 638,3 KB de código), com 15
pedidos em vez de 13; a moldura do shell apareceu em 522 ms em vez de 615 ms
com 120 ms de RTT.

Uma primeira rodada mostrou a ida da lista de organizações para o Início
baixando três chunks no clique (17 KB, cerca de +200 ms com 120 ms de RTT).
A lista passou a pré-carregar o layout e o Início com o navegador ocioso, e o
clique não baixa mais JS (tabela acima).

## Proteção contra regressão

- `apps/console/src/route-chunks.test.ts` percorre os imports estáticos do
  código e falha se o `main`, o layout protegido ou o layout da organização
  alcançarem o texto dos termos, a gestão da organização, a paleta ou outra
  tela preguiçosa. Conferido ao contrário: um import estático de
  `terms-of-use` no layout da organização reprova o teste.
- `apps/console/console-preload.test.ts` cobre os preloads e o preconnect.
- `budget.json` (`ci:budget`) segura o tamanho do `main` e do `console-shared`.

## O que não foi medido

- Rede real e a produção: os tempos servem à comparação.
- O cenário `documents` do roteiro de navegação (ver acima).
- A passagem do login para o console: o roteiro só mede a carga já com
  sessão. O login pré-carrega com o navegador ocioso o layout protegido, as
  páginas de `/console` e o layout e o Início da organização.
