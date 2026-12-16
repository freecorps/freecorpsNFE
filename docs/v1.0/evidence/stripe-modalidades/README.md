# Modalidades da conexão Stripe

O Chromium abriu o formulário de criação com uma atividade sintética e uma
consulta de perfil simulada. Em 375 e 1440 px, nos temas claro e escuro,
o formulário não excedeu a largura da janela e o axe não detectou violações.
As mesmas medições passaram na base `a1c7d94a`.

O teste `vp test run apps/console/src/stripe/stripe.test.tsx` cobre a edição
de uma conexão antiga, a escolha de **Só assinaturas** e os eventos exibidos
no guia. A prova visual não inclui sessão autenticada ou contato com o Stripe.
