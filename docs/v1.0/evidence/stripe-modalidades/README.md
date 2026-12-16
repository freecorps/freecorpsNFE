# Modalidades da conexão Stripe

O Chromium abriu o formulário de criação com uma atividade sintética e uma
consulta de perfil simulada. A medição inicial usou o commit `15ce266d`.
Após o ajuste de acessibilidade, as capturas abaixo foram refeitas com
`stripe-config.tsx` na versão Git `4cd08dda` (hash do arquivo).
O grupo “Para quais cobranças emitir?” reuniu quatro opções. A seta para
a direita selecionou “Só assinaturas” e a esquerda voltou à primeira opção.
Em cada combinação,
a largura do documento coincidiu com a da janela e o axe não detectou
violações no formulário. As mesmas medições passaram na base `a1c7d94a`.

| Largura | Tema claro                           | Tema escuro                          |
| ------- | ------------------------------------ | ------------------------------------ |
| 375 px  | [Celular claro](form-375-light.png)  | [Celular escuro](form-375-dark.png)  |
| 1440 px | [Desktop claro](form-1440-light.png) | [Desktop escuro](form-1440-dark.png) |

O teste `vp test run apps/console/src/stripe/stripe.test.tsx` cobre a edição
de uma conexão antiga, a escolha de **Só assinaturas** e os eventos exibidos
no guia. A prova visual não inclui sessão autenticada ou contato com o Stripe.
