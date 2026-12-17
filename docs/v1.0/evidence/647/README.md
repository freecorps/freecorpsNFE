# Acabamento do console (#647)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647).
> `media.sha256` confere qualquer cópia.

Medição de 12/12/2026 no worktree local, com Convex local e a conta sintética
de [verify-console](../../../../.agents/skills/verify-console/SKILL.md)
(organização "Verificação do console", empresa de demonstração, uma NF-e
sintética importada pela REST, um projeto e um webhook). A rodada "antes" usou
o código de `origin/main` (`d07b2d82`) no mesmo worktree e no mesmo banco; a
"depois", o da PR. O roteiro [capture.mjs](capture.mjs) abre cada tela no
Chromium headless do Playwright, nos temas Claro e Escuro, a 1440 e 375 px (os
termos também a 320 px), recorta a região do ponto, roda o axe (WCAG 2 A/AA e
2.1 AA), mede a rolagem horizontal da página e guarda os erros do console do
navegador.

## Resultado

| Ponto                     | Antes                                                               | Depois                                                         |
| ------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1. Aviso do DANFE         | Quebra em três linhas na largura do botão                           | Uma linha abaixo da fileira de ações                           |
| 2. Ações do documento     | Quatro botões com o mesmo peso                                      | "Baixar DANFE (PDF)" é a ação principal                        |
| 3. "Tudo em dia" a 375 px | Texto no meio do cartão, longe do ícone                             | Texto e "O que conferimos" na coluna ao lado do ícone          |
| 4. Área de arrastar       | Instrução em 12 px, menor que a linha de limites (13 px)            | Instrução em 14 px, o texto base                               |
| 5. Origem da importação   | Repete "Projeto" quando o nome começa assim                         | Teste de unidade; a conta sintética não tem esse nome          |
| 6. Tabelas de referência  | Seletor corta o rótulo; erro `REFERENCE_UNAVAILABLE` no console     | Rótulo inteiro; nenhum erro no console                         |
| 7. Destino do webhook     | Nome 12 px à direita do cabeçalho                                   | Alinhado ao cabeçalho                                          |
| 8. Termos a 320 px        | Uma URL alarga o texto, que corta à direita; nada indica mais texto | Texto quebra dentro da caixa; fundo, borda e sombra de rolagem |

As 26 capturas de cada rodada estão em [result.json](result.json): nenhuma
violação de axe e nenhuma rolagem horizontal da página, antes e depois. O
único erro de console da rodada "antes" é o `REFERENCE_UNAVAILABLE` das
quatro capturas de Tabelas de referência; a rodada "depois" não tem erro de
console. A caixa dos termos a 320 px media 277 px de conteúdo em 256 px
visíveis antes e mede 256 em 256 depois.

Cada imagem traz o antes à esquerda (ou em cima) e o depois à direita (ou
embaixo):

![Detalhe do documento, Claro, 1440 px](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647/documento-light-1440.png)
![Detalhe do documento, Escuro, 375 px](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647/documento-dark-375.png)
![Início, Claro, 375 px](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647/inicio-light-375.png)
![Início, Escuro, 375 px](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647/inicio-dark-375.png)
![Importar XML, Escuro, 1440 px](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647/importar-dark-1440.png)
![Tabelas de referência, Claro, 1440 px](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647/referencias-light-1440.png)
![Webhooks, Escuro, 1440 px](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647/webhooks-dark-1440.png)
![Termos de uso, Claro, 320 px](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647/termos-light-320.png)
![Termos de uso, Escuro, 320 px](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/647/termos-dark-320.png)

Os nove pares acima, montados a partir dos recortes, estão no commit
`dca2026b`. Os 52 recortes individuais (26 por rodada) ficaram fora do Git, em
`.ci-results/647/`; [media.sha256](media.sha256) tem o hash de cada recorte e
de cada par. O
[result.json](result.json) desta pasta junta os `report.json` das duas rodadas.

## Não comprovado

- O ponto 5 só por teste de unidade
  (`apps/console/src/lib/product-components.test.tsx`): o projeto sintético não
  tem nome começado por "Projeto".
- O aviso "Tabela ainda indisponível" não foi recortado; a tela o mostra
  abaixo do formulário, e o teste de `references-company.test.tsx` confere o
  texto, o papel `status` e a ausência de erro no console.
- Leitor de tela e navegador fora do Chromium.
