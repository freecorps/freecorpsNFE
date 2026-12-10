# Código do painel dividido por rota (#566)

Medição de 10/12/2026 sobre a base `67f35c6` ("antes") e a branch da #566
("depois"), no worktree local.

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

| Rota                         | JS antes (br) | JS depois (br) |     Δ br | JS antes (gzip) | JS depois (gzip) | arquivos antes/depois |
| ---------------------------- | ------------: | -------------: | -------: | --------------: | ---------------: | --------------------: |
| `/login`                     |      164,7 KB |       151,1 KB | −13,6 KB |        191,2 KB |         176,2 KB |                   9/8 |
| `/signup`                    |      167,5 KB |       153,9 KB | −13,6 KB |        194,3 KB |         179,3 KB |                  10/9 |
| `/console`                   |      164,7 KB |       164,7 KB |   0,0 KB |        191,2 KB |         191,5 KB |                  9/11 |
| `/app`                       |      201,1 KB |       180,2 KB | −20,9 KB |        233,5 KB |         210,1 KB |                 13/13 |
| `/app/:org` (Início)         |      201,1 KB |       176,8 KB | −24,3 KB |        233,5 KB |         205,3 KB |                 13/13 |
| `/app/:org/documents`        |      255,2 KB |       223,5 KB | −31,7 KB |        295,1 KB |         258,6 KB |                 17/16 |
| `/app/:org/companies`        |      257,1 KB |       229,0 KB | −28,1 KB |        299,9 KB |         267,3 KB |                 16/16 |
| `/app/:org/issuances`        |      232,7 KB |       204,3 KB | −28,4 KB |        270,4 KB |         237,3 KB |                 16/16 |
| `/app/:org/developer/:s`     |      258,2 KB |       224,5 KB | −33,7 KB |        303,0 KB |         264,2 KB |                 17/15 |
| `/app/:org/settings/members` |      201,1 KB |       174,1 KB | −27,0 KB |        233,5 KB |         202,2 KB |                 13/13 |
| `/accept-invitation`         |      201,1 KB |       166,1 KB | −35,0 KB |        233,5 KB |         193,1 KB |                 13/12 |
| `/termos`                    |      188,3 KB |       174,7 KB | −13,6 KB |        219,0 KB |         204,1 KB |                 12/11 |

O CSS (`main.css`, 14,7 KB em brotli) é o mesmo em todas as rotas e não mudou.

**Documentos.** Antes, a página baixava `terms-of-use` (12,6 KB br),
`capture-terms` (3,0 KB) e o chunk de organizações inteiro (18,1 KB), com
Membros, Convites, Configurações, Encerramento, aceite de convite e Início.
Depois, baixa o layout da organização (3,9 KB) e o layout protegido com o
shell (10,4 KB); nenhum dos três vem junto. O `main` caiu de 69,9 KB para
56,3 KB br, sem o shell, a lateral e as páginas de `/console`.

**`/console`** fica igual em bytes e ganha dois pedidos: o layout protegido e
as páginas de `/console` viraram chunks próprios. É uma rota de passagem, que
redireciona para a organização.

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
linhas; a tabela completa sai de `navigation-bench.mjs --report`.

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
