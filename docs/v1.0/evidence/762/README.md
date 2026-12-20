# Termos de uso ao criar a organização (#762)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/762).
> `media.sha256` confere qualquer cópia.

Medição de 12/12/2026 no worktree local, com Convex local e uma conta
sintética criada em `/signup` (sem organização), na tela "Organizações",
termos de uso de 12/12/2026. As capturas saíram do navegador do T3 Code. A
rodada "antes" trocou só o componente carregado pelo formulário de volta para
o aceite antigo (`TermsOfUseAcceptance`, o texto dentro do formulário), no
mesmo worktree e na mesma conta; a "depois" usa o código da PR.

## Resultado

| 1280 × 800                     | Antes                         | Depois                           |
| ------------------------------ | ----------------------------- | -------------------------------- |
| Caixa do texto (largura)       | 311 px, ao lado do formulário | 652 px, num diálogo de leitura   |
| Caixa do texto (altura)        | 400 px                        | 512 px                           |
| Texto a rolar                  | 20 253 px                     | 11 413 px                        |
| Formulário "Criar organização" | 775 px, a página rola         | 485 px, cabe na tela com o botão |

A 375 × 667, o diálogo ocupa a tela sem rolar ele mesmo: só o texto rola
(280 × 315 px), com "Aceitar os termos" e "Fechar" à vista. A página não rola
na horizontal.

Teclado, a 1280 px: Tab chega a "Ler os termos de uso"; Enter abre o diálogo
com o foco em "Fechar"; o texto continua sendo uma região focável (`tabindex=0`), antes dos botões;
Esc ou "Fechar" fecham sem marcar; Tab até "Aceitar os termos" e Enter marcam a
caixa e devolvem o foco ao botão que abriu.

![Antes, formulário, escuro, 1280 × 800](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/762/antes-formulario-escuro-1280x800.png)
![Depois, formulário, escuro, 1280 × 800](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/762/depois-formulario-escuro-1280x800.png)
![Depois, diálogo, escuro, 1280 × 800](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/762/depois-dialogo-escuro-1280x800.png)
![Depois, diálogo, claro, 1280 × 800](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/762/depois-dialogo-claro-1280x800.png)
![Depois, formulário, escuro, 375 × 667](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/762/depois-formulario-escuro-375x667.png)
![Depois, diálogo, escuro, 375 × 667](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/762/depois-dialogo-escuro-375x667.png)

## Não comprovado

Leitor de tela real e axe não rodaram nesta medição; a estrutura (diálogo
rotulado "Termos de uso", região rotulada com o texto, títulos de nível 3
abaixo do título do diálogo) está nos testes de
`apps/console/src/organizations/organizations.test.tsx`.
