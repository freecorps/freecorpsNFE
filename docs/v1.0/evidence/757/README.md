# Link para os planos no menu da landing (#757)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/757).
> `media.sha256` confere qualquer cópia.

Conferência de 12/12/2026 no worktree local, com o `vp dev` de `apps/console`
servindo a landing e o navegador de preview do T3 Code. Sem Convex e sem
dados: a landing é estática.

## O que foi exercitado

- **Desktop, 1280 × 720.** O menu do topo mostra Demonstração, Cobertura,
  Desenvolvedores, Planos e Docs. Um clique em "Planos" a partir do topo leva
  `#planos` ao topo da janela (o `top` da seção chega a 0 px depois da
  rolagem suave), igual a "Desenvolvedores".
- **Desktop no limite, 961 px** (um pixel acima do ponto em que o menu vira
  gaveta). Os cinco links cabem em uma linha: `.top-inner` com
  `scrollWidth` igual ao `clientWidth` (946 px), sem quebra; a navegação vai
  de 236 a 695 px e os botões de conta, de 741 a 908 px.
- **Celular, 390 × 844 (iPhone 12 Pro).** O menu móvel abre sem JavaScript e
  lista os mesmos cinco links. Um toque em "Planos" fecha o menu e deixa o
  título "Preço fechado. Sem taxa de implantação." logo abaixo do cabeçalho.

O teste `tests/publicSite.test.ts` › "leva aos links do cabeçalho por um menu
que abre sem JavaScript no telefone" confere o link `#planos` no cabeçalho, a
mesma lista no menu móvel e a seção `#planos` no `main`.

## Capturas

| Arquivo                          | O que mostra                                                    |
| -------------------------------- | --------------------------------------------------------------- |
| `depois-menu-desktop-1280.png`   | Cabeçalho do desktop com "Planos" (recorte de 200 px de altura) |
| `depois-planos-desktop-1280.png` | Janela depois do clique em "Planos"                             |
| `depois-menu-celular-390.png`    | Menu móvel aberto                                               |
| `depois-planos-celular-390.png`  | Janela depois do toque em "Planos"                              |

Os hashes estão em [media.sha256](media.sha256).
