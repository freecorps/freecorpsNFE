# Membros, detalhe da empresa e cadastro sem salto quando o dado chega (#645)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/645).
> `media.sha256` confere qualquer cópia.

Medição de 11/12/2026 sobre a base `9e6e9f2` ("antes") e a mesma base com a
mudança da #645 ("depois"), no worktree local, com a conta e as organizações
sintéticas de `verify-console` (`seed-account.mjs`) e dez empresas sintéticas
a mais na organização com dados (`measure.mjs --seed-companies`), que fica
com onze. Depois do rebase sobre `2e63cb3` (com a #729, que leva o
foco ao título ao navegar), uma rodada do "depois" repetiu os mesmos valores,
salvo 0,003 em `/forgot-password` no desktop.

## Como foi medido

- `measure.mjs`: o console do `bun run dev` do worktree, Chromium headless,
  cache desligado, 1440×900 e 375×812 com toque e CPU 4x. Três rodadas por
  tela e perfil; o CLS é a maior janela de sessão de `layout-shift`, sem os
  deslocamentos logo depois de uma entrada.
- O Slow 4G da CDP não atrasa mensagens de WebSocket, e no Vite dev ele mede
  o carregamento módulo a módulo do servidor de desenvolvimento (cerca de
  40 s até a primeira tela). O script atrasa então cada resposta do Convex em
  1125 ms, o RTT do Slow 4G, na ordem em que saiu: é a chegada do dado depois
  da tela, a causa dos saltos. `THROTTLE=1` liga também o Slow 4G da CDP.
- `filmstrip.mjs` monta, da primeira rodada de cada lado, o quadro anterior e
  o posterior ao maior deslocamento e o quadro final.
- Os roteiros gravam em `.ci-results/cls/`, fora do Git; `antes.json` e
  `depois.json` são os relatórios das rodadas, sem os caminhos locais dos
  vídeos.

## Resultado

Maior CLS das três rodadas, com três casas. As rodadas repetiram o valor,
salvo no detalhe da empresa no desktop (0,004, 0,004 e 0,0002, antes e
depois) e em `/forgot-password` no celular depois (0,0005, 0,0001 e 0,0001).
Os "0,000" são valores menores que 0,001; os de cada rodada estão em
`antes.json` e `depois.json`.

| Tela                                 | Perfil  | CLS antes | CLS depois |
| ------------------------------------ | ------- | --------: | ---------: |
| Membros, organização com 11 empresas | 1440 px |     0,071 |      0,004 |
| Membros, organização com 11 empresas | 375 px  |     0,267 |      0,009 |
| Membros, organização sem empresas    | 1440 px |     0,071 |      0,037 |
| Membros, organização sem empresas    | 375 px  |     0,267 |      0,009 |
| Detalhe da empresa                   | 1440 px |     0,004 |      0,004 |
| Detalhe da empresa                   | 375 px  |     0,144 |      0,000 |
| `/signup`                            | 1440 px |     0,151 |      0,000 |
| `/signup`                            | 375 px  |     0,152 |      0,000 |
| `/forgot-password`                   | 1440 px |     0,110 |      0,000 |
| `/forgot-password`                   | 375 px  |     0,105 |      0,000 |

O 0,004 que fica no desktop é a barra lateral do shell quando a organização
chega (`app-sidebar__scroll`), igual nas duas rodadas e fora desta issue.

## O que se movia e por quê

| Tela                                                              | O que se movia                     | Causa                                                                                                                                                                                                                                                             | Correção                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/signup`, `/verify-email`, `/forgot-password`, `/reset-password` | O cartão inteiro                   | Enquanto `account.capabilities` não respondia, um esqueleto de quatro linhas ocupava o lugar do formulário, várias vezes mais alto                                                                                                                                | O formulário aparece de imediato, com o envio desabilitado até a resposta (`session/account-forms.tsx`). O esqueleto fica para quem já tem sessão e vai ao console                                                                                                                                                                                       |
| Membros                                                           | "Convidar uma pessoa" e "Convites" | A tabela esperava com três linhas genéricas, mais baixas que a linha do membro (no celular, um cartão de 192 px); o convite esperava com duas linhas no lugar do formulário inteiro; a grade de empresas do convite crescia de duas linhas para todas as empresas | `DataTable loading` mantém o cabeçalho e desenha a linha com o `placeholder` de cada coluna, nas classes da célula real; o formulário de convite aparece de imediato com **Enviar convite** desabilitado e a promessa do e-mail com o lugar guardado e invisível (`ui-reserve`); a grade de empresas rola numa altura fixa (15rem) que o esqueleto ocupa |
| Detalhe da empresa, celular                                       | O corpo da página, 29 px           | A pilha mono caía na Consolas no Windows, com dígitos de 0,55em contra 0,6em da Geist Mono: o CNPJ cabia na linha do selo e, quando a Geist Mono chegava, o selo descia                                                                                           | `Geist Mono Fallback` (`ui/tokens.css`): a Consolas escalada para o avanço da Geist Mono, com o ascent e o descent dela, valores lidos dos arquivos das fontes                                                                                                                                                                                           |

Na organização sem empresas a grade reservada é maior que o aviso "Nenhuma
empresa cadastrada" e "Convites" sobe ao chegar o dado: 0,037 no desktop,
abaixo do limite de 0,1. Com mais membros do que a linha reservada, a tabela
cresce para baixo; a primeira página típica é o proprietário sozinho.

Num painel sem e-mail de contas (`account.capabilities` com `registration` ou
`invitationEmail` em `false`), o formulário dá lugar, uma vez, ao aviso de
indisponível quando a resposta chega; a medição cobre só o perfil com e-mail.
O que promete o envio de um e-mail fica invisível até a resposta.

## Tiras

- [Membros, celular](https://github.com/freecorps/freecorpsNFE/blob/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/645/filmstrip-membros-celular.png)
- [Membros, desktop](https://github.com/freecorps/freecorpsNFE/blob/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/645/filmstrip-membros-desktop.png)
- [Detalhe da empresa, celular](https://github.com/freecorps/freecorpsNFE/blob/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/645/filmstrip-empresa-celular.png)
- [Cadastro, celular](https://github.com/freecorps/freecorpsNFE/blob/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/645/filmstrip-signup-celular.png)
- [Recuperação de senha, desktop](https://github.com/freecorps/freecorpsNFE/blob/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/645/filmstrip-forgot-password-desktop.png)

## O que não foi medido

- O site publicado: o cadastro foi medido no console local, com o mesmo
  componente; o 4G real e o Worker de produção ficam para a conferência
  depois do deploy.
- Safari e Firefox: só Chromium. No macOS e no Android a pilha mono já cai em
  fontes de 0,6em (Menlo, Droid Sans Mono), e o fallback novo não se aplica.
