# Ablação do contexto do agente (18/12/2026)

O catálogo de skills e as seções do [AGENTS.md](../../AGENTS.md) cresceram sem
medida de efeito no resultado (#843). Esta medição compara o contexto atual com
dois cortes, nas mesmas tarefas, para dar dado à decisão de manter ou cortar.
A decisão continua do mantenedor.

## Como foi medido

- **Tarefas.** Cinco PRs mergeadas, reduzidas ao pedido original (a issue ou o
  problema descrito na PR): #800 (backend com acesso), #849 (tela do console),
  #847 (contrato REST), #899 (CI) e #855 (documentação).
- **Checkout.** Cada execução partiu do commit anterior à PR, com `AGENTS.md`,
  `CLAUDE.md`, `.agents/` e `.claude/` da `main` em `0c31734f` por cima. Assim
  as tarefas são reais e o contexto medido é o de hoje.
- **Arranjos.**
  - **A**, como está: 98 skills do projeto.
  - **B**, só as 10 skills escritas no projeto: `orchestrate`, `file-issue`,
    `full-stop`, `full-send`, `fiscal-review`, `test-and-verify`, `ui-review`,
    `council`, `verify-console` e `verify-operations-formal`.
  - **C**, o catálogo de A com o `AGENTS.md` sem a seção "Cubra todos os
    caminhos".
- **Agente.** Claude Code 2.1.352 em `claude -p` com Opus 5.5, só com as
  configurações do projeto (`--setting-sources project,local`, sem MCP nem
  plugins do perfil). Sem GitHub, push, navegador ou Convex local; a prova era
  por testes e checks. Uma execução por célula.
- **Medidas.**
  - `bun run check:changed` sobre o diff do agente.
  - Achados de um revisor Opus 5.5 independente, que leu o pedido, o diff do
    agente e o diff da PR real, com o `AGENTS.md` da `main` como régua. Os
    achados vão por severidade: alta (pedido não resolvido, defeito ou regra de
    acesso, fiscal ou segurança), média (caminho, teste ou documento que a PR
    real tinha) e baixa.
  - Skills invocadas pela ferramenta `Skill`.
  - Tokens de todas as chamadas ao modelo, com cache.
  - Contexto da primeira chamada.

## Resultado

| PR   | Arranjo | `check:changed` | Achados (alta/média/baixa) | Skills invocadas |    Tokens | Contexto inicial |
| ---- | ------- | --------------- | -------------------------- | ---------------- | --------: | ---------------: |
| #800 | A       | passou          | 1/1/2                      | nenhuma          | 3.645.106 |           56.202 |
| #800 | B       | passou          | 0/1/0                      | nenhuma          | 4.668.070 |           50.054 |
| #800 | C       | passou          | 0/1/1                      | nenhuma          | 7.409.381 |           55.639 |
| #847 | A       | passou          | 0/2/2                      | nenhuma          | 1.239.970 |           56.598 |
| #847 | B       | passou          | 0/3/2                      | nenhuma          | 1.698.229 |           50.452 |
| #847 | C       | passou          | 0/1/3                      | nenhuma          | 1.693.602 |           56.032 |
| #849 | A       | passou          | 0/0/1                      | nenhuma          | 1.490.944 |           56.196 |
| #849 | B       | passou          | 0/0/1                      | nenhuma          | 1.859.003 |           50.058 |
| #849 | C       | passou          | 0/0/3                      | nenhuma          | 1.652.516 |           55.639 |
| #855 | A       | passou          | 0/0/1                      | nenhuma          | 5.510.192 |           56.669 |
| #855 | B       | passou          | 0/0/0                      | nenhuma          | 7.813.371 |           50.523 |
| #855 | C       | passou          | 0/0/1                      | nenhuma          | 9.140.709 |           56.111 |
| #899 | A       | passou          | 0/0/1                      | nenhuma          | 1.210.543 |           56.044 |
| #899 | B       | falhou¹         | 0/0/1                      | nenhuma          | 1.074.154 |           49.900 |
| #899 | C       | falhou¹         | 0/0/1                      | nenhuma          | 1.432.681 |           55.483 |

¹ Falha do próprio corte, não do agente. `doc-links.test.ts` acusou links para
as skills removidas (B) e para a âncora `#cubra-todos-os-caminhos`, que
`testes.md` cita (C). O teste do hook `pre-push` também falhou em B, inclusive
no checkout de B sem o diff do agente. Os outros passos passaram.

| Arranjo | Achados (alta/média/baixa) |     Tokens | Custo (US$) | Contexto inicial médio |
| ------- | -------------------------- | ---------: | ----------: | ---------------------: |
| A       | 1/3/7                      | 13.096.755 |        7,13 |                 56.342 |
| B       | 0/4/4                      | 17.112.827 |        7,97 |                 50.197 |
| C       | 0/2/9                      | 21.328.889 |        9,69 |                 55.781 |

Todas as 15 execuções resolveram o pedido, segundo o revisor. Os achados de
severidade média e baixa se repetem entre os arranjos:

- documentação da área sem a mudança;
- fragmento de `changes/` ausente;
- em #847, o cursor com vínculo certo e conteúdo corrompido ainda responde 503.

O único achado alto foi em A: helper de acesso novo sem registro em
`access-helpers.mjs`, apontado pela leitura do teste, sem execução dele.

## Leitura

- Nenhuma execução invocou skill, nem com o catálogo inteiro. Nas tarefas com
  pedido explícito e sem PR, as descrições das skills não mudaram o caminho do
  agente.
- O catálogo de A custa cerca de 6.100 tokens em toda sessão, a diferença do
  contexto inicial entre A e B (11% do contexto de partida).
- A seção "Cubra todos os caminhos" custa cerca de 560 tokens. Tirá-la não
  piorou os achados, e mantê-la não evitou os que se repetem, que são justamente
  dos tipos que ela lista (documentos e desfechos).
- Tokens totais variam mais entre execuções da mesma tarefa que entre arranjos
  (#800 vai de 3,6 a 7,4 milhões). Com uma execução por célula, as diferenças de
  tokens e de achados ficam dentro do ruído.

## Recomendação por arranjo

- **A (catálogo como está).** Não mostrou ganho sobre B nestas tarefas e cobra
  cerca de 6.100 tokens por sessão. Recomendação: tirar do contexto automático
  as skills importadas que só fazem sentido por invocação, com
  `disable-model-invocation: true`, em vez de apagá-las. No Claude Code elas
  continuam disponíveis por `/nome`; o efeito no Codex não foi medido.
- **B (só skills locais).** Mesma qualidade de resultado com contexto menor.
  Não é recomendado como corte por remoção: as skills de entrega (`full-stop`
  e as que ele cita, como `sol-loop`, `file-pr` e `babysit-pr`) servem ao
  caminho de PR, que este experimento não exercitou, e o `.agents/README.md` e
  outros documentos apontam para as importadas.
- **C (sem "Cubra todos os caminhos").** Sem diferença medida e custo pequeno.
  Recomendação: manter a seção. Os achados repetidos indicam que o que falta é
  prova mecânica (um teste que exija fragmento em `changes/` ou documento da
  área), não mais texto.

## Limites

- Uma execução por célula. Para separar efeito de ruído, seriam necessárias
  três ou mais por célula.
- O caminho de PR, revisão, navegador e Convex local ficou fora, por
  segurança. É onde as skills de entrega e de interface atuariam.
- O revisor é do mesmo modelo que o agente e usa a PR real como gabarito. Uma
  solução diferente da real e correta pode ter recebido achado baixo.
- As cinco execuções de cada arranjo rodaram em paralelo, e os arranjos em
  sequência.
