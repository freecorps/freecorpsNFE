# Título de aba por tela, foco ao navegar e foco mantido nos envios (#657)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/657).
> `media.sha256` confere qualquer cópia.

Revisão visual de 11/12/2026 no worktree local (`bun run dev`, Convex local),
com uma conta e uma organização sintéticas criadas pelo cadastro em `/signup`
(`revisao657@development.invalid`, organização "Equipe Ipê Sintética", papel
`owner`). Chromium headless do Playwright, roteiro em
[capture.mjs](capture.mjs).

## O que foi exercitado

Em cada combinação de tema (Claro, Escuro e Sistema com o sistema operacional
em escuro) e largura (1440 px e 375 px):

1. Abrir `/app/<organização>/documents` direto pela URL e ler
   `document.title` e `document.activeElement`.
2. Só pelo teclado, levar o foco ao link "Membros" da lateral (em 375 px,
   depois de abrir a gaveta) e pressionar Enter.
3. Numa sessão sem login, preencher e-mail e uma senha errada em `/login` e
   pressionar Enter.
4. axe-core 4.14 (`wcag2a` e `wcag2aa`) e rolagem horizontal da página nas
   telas dos passos 2 e 3.

## Resultado

| Combinação    | Carga direta: título / foco              | Depois de Enter em "Membros"               | Login com senha errada | axe | Rolagem horizontal |
| ------------- | ---------------------------------------- | ------------------------------------------ | ---------------------- | --- | ------------------ |
| Claro, 1440   | "Documentos · Freecorps Fiscal" / `body` | "Membros · Freecorps Fiscal", foco no `h1` | foco em `#password`    | 0   | não                |
| Claro, 375    | "Documentos · Freecorps Fiscal" / `body` | "Membros · Freecorps Fiscal", foco no `h1` | foco em `#password`    | 0   | não                |
| Escuro, 1440  | "Documentos · Freecorps Fiscal" / `body` | "Membros · Freecorps Fiscal", foco no `h1` | foco em `#password`    | 0   | não                |
| Escuro, 375   | "Documentos · Freecorps Fiscal" / `body` | "Membros · Freecorps Fiscal", foco no `h1` | foco em `#password`    | 0   | não                |
| Sistema, 1440 | "Documentos · Freecorps Fiscal" / `body` | "Membros · Freecorps Fiscal", foco no `h1` | foco em `#password`    | 0   | não                |
| Sistema, 375  | "Documentos · Freecorps Fiscal" / `body` | "Membros · Freecorps Fiscal", foco no `h1` | foco em `#password`    | 0   | não                |

A carga a frio por `/console`, que redireciona até o Início da organização,
terminou com "Início · Freecorps Fiscal", o foco no `body` e o primeiro Tab em
"Pular para o conteúdo".

O contorno de foco do `h1` abraça o texto (`width: fit-content`) com
afastamento de 4 px, como os títulos que já recebiam foco
(`gestao-heading-focus`). Na primeira captura ele ocupava a coluna inteira do
cabeçalho; a regra em `ui/ui.css` corrigiu antes destas capturas.

## Não visto

- Antes, na `origin/main`: não capturado. O comportamento anterior está
  medido na issue: o título fixo "Freecorps Fiscal · Painel" em toda tela e o
  foco no link da lateral ou no `body`.
- Documentos com lista, detalhe e filtros: a conta sintética não tem
  documentos importados. Os casos estão cobertos em
  `documents/documents-flow.test.tsx` (jsdom).
- Leitor de tela real (NVDA, VoiceOver).

## Arquivos

- Capturas selecionadas: `navegacao-membros-light-1440.png`,
  `navegacao-membros-dark-375.png`, `login-senha-errada-dark-1440.png` e
  `login-senha-errada-light-375.png`.
- `media.sha256`: hash das 12 capturas da matriz.
