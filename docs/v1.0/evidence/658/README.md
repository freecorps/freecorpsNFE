# Página atual, nomes por linha, títulos e cores forçadas (#658)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/658).
> `media.sha256` confere qualquer cópia.

Revisão de 12/12/2026 no worktree local (`bun run dev`, Convex local), com
uma conta, uma organização, uma empresa, um projeto e uma chave sintéticos
criados pelo cadastro em `/signup` e pela UI. Chromium headless do
Playwright, roteiro em [capture.mjs](capture.mjs), resultado em
[results.json](results.json). axe-core com as tags WCAG A e AA (2.0, 2.1 e
2.2).

## O que foi exercitado e o resultado

| Item da issue           | Tela                                 | Resultado                                                                                                                                                                         |
| ----------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Página atual         | Detalhe da empresa e Consultar DANFE | Um só `aria-current="page"`, no destino da lateral ("Empresas", "Consultar DANFE"); "Todas as empresas" e os dois "Importar XML" não levam mais a marca                           |
| 2. Nomes repetidos      | Operação e suporte, Uso e plano      | "Investigar esta referência: <ação>, <hora>", "Detalhes técnicos: <ação>, <hora>" e "Como conta: <unidade>", todos distintos                                                      |
| 3. Títulos dos termos   | `/app`                               | Nível 2 só para "Suas organizações" e "Criar organização"; os títulos dos termos são nível 3                                                                                      |
| 4. Início               | `/app/<organização>`                 | "Últimos documentos" e "Últimas importações" são nível 3 dentro de "Recentes"                                                                                                     |
| 5. "Criar organização"  | `/app`                               | O botão fica habilitado; enviar vazio leva o foco ao nome; com o nome, ao aceite, com "Marque o aceite dos termos de uso para criar a organização." ligado por `aria-describedby` |
| 6. Cores forçadas       | Chaves de API de um projeto          | Ver abaixo                                                                                                                                                                        |
| 7. Espaçamento de texto | Landing, seção da reforma            | Não reproduzido; ver abaixo                                                                                                                                                       |

axe sem violações em Chaves de API, detalhe da empresa, Consultar DANFE, Uso
e plano e Operação e suporte. Em `/app` ficou uma violação anterior a esta
PR e fora do escopo: `label-content-name-mismatch` na marca da lateral
(`.app-brand`, nome "Freecorps Fiscal, início"), regra experimental do axe;
o marcador não muda nesta PR.

## Cores forçadas (item 6)

Emulação `forced-colors: active` do Chromium, esquema escuro. Antes, com o
CSS da `main` ([results-antes-css.json](results-antes-css.json)): o item
atual da lateral e a aba "Chaves de API" tinham a mesma cor dos outros, e
"Rotacionar", "Revogar" e "Criar chave" não tinham borda. Depois: o item e
a aba atuais levam `Highlight`/`HighlightText` (fundo ciano, texto preto na
paleta emulada) e os três botões ganham borda de 1 px.

| Antes                                                                                                                                                                                               | Depois                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![Chaves de API em cores forçadas, antes](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/658/chaves-cores-forcadas-antes.png) | ![Chaves de API em cores forçadas, depois](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/658/chaves-cores-forcadas-depois.png) |

![Criar organização enviado sem o aceite, com o erro junto da caixa](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/658/criar-organizacao-sem-aceite.png)

## Espaçamento de texto (item 7)

Com `line-height: 1.5`, `letter-spacing: 0.12em`, `word-spacing: 0.16em` e
`margin-bottom: 2em` nos parágrafos, de 320 a 1440 px (320, 360, 375, 600, 640,
700, 820, 821, 900, 1024, 1280 e 1440), nenhum rótulo da reforma saiu da
própria caixa nem da tela. Acima de 820 px,
`.reform-range` é texto só para leitor de tela (recorte de 1 px): o ano
aparece no eixo. Uma medida que compara `scrollWidth` com `clientWidth`
acusa esse recorte como corte, o que é o provável motivo do relato. Não houve
mudança de código para este item.

## Não visto

- Alto contraste real do Windows; só a emulação do Chromium.
- Leitor de tela real (NVDA, VoiceOver).
- Operação e suporte com 17 registros: a conta sintética tem seis. Duas
  ações iguais no mesmo minuto repetiriam o nome, porque a hora vai até o
  minuto.

## Arquivos

- Capturas no commit `dca2026b`: `chaves-cores-forcadas-antes.png`,
  `chaves-cores-forcadas-depois.png` e `criar-organizacao-sem-aceite.png`.
- `media.sha256`: hash das dez capturas do conjunto (`antes/` e `depois/`),
  incluindo as de esquema claro, sem cores forçadas e da reforma.
