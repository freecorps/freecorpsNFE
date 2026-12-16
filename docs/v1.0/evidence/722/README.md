# Alvos de toque no login (#722)

No Chromium local com toque emulado, viewport de 375 × 812 px e tema claro,
os links de conta em `/login` passaram de 17 para 44 px de altura. O seletor
de tema passou de 36 para 44 px. A largura da página permaneceu em 375 px.

| [Antes](login-antes.png) | [Depois](login-depois.png) |
| ------------------------ | -------------------------- |
| `52d0fce6`               | `c14650dd`                 |

Para repetir, abra o login sem sessão, confirme que a consulta de mídia
`(pointer: coarse)` está ativa e meça `getBoundingClientRect().height` nos
links de `.auth-links` e no botão de tema do cabeçalho. As capturas mostram
o espaçamento das ações. A rolagem em iPhone físico segue na #862.
