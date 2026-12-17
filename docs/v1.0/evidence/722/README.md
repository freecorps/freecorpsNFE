# Alvos de toque no login (#722)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/722).
> `media.sha256` confere qualquer cópia.

No Chromium local com toque emulado, viewport de 375 × 812 px e tema claro,
os links de conta em `/login` passaram de 17 para 44 px de altura. O seletor
de tema passou de 36 para 44 px. A largura da página permaneceu em 375 px.

| [Antes](https://github.com/freecorps/freecorpsNFE/blob/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/722/login-antes.png) | [Depois](https://github.com/freecorps/freecorpsNFE/blob/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/722/login-depois.png) |
| --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `52d0fce6`                                                                                                                              | `c14650dd`                                                                                                                                |

Para repetir, abra o login sem sessão, confirme que a consulta de mídia
`(pointer: coarse)` está ativa e meça `getBoundingClientRect().height` nos
links de `.auth-links` e no botão de tema do cabeçalho. As capturas mostram
o espaçamento das ações. A rolagem em iPhone físico segue na #862.
