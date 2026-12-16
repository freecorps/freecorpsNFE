# Início da emissão pelo Stripe

Formulário de criação com perfil sintético em Chromium, isolado da sessão e
do Convex. A consulta do perfil devolveu uma atividade de exemplo. As capturas
mostram o campo de data com foco e o aviso de migração.

| Largura | Excesso horizontal antes | Depois | Violações no axe depois |
| ------- | ------------------------ | ------ | ----------------------- |
| 375 px  | 16 px                    | 0 px   | 0                       |
| 1440 px | 266 px                   | 0 px   | 0                       |

Medição de `document.documentElement.scrollWidth` contra a largura da janela,
nos temas claro e escuro, com a base `bbb3903f`. A legenda oculta do formulário
ocupava a largura da janela. O grupo agora recebe o mesmo nome por
`aria-label`. O axe examinou o formulário, sem a navegação do Painel.

Para conferir o envio da data e a leitura do início salvo em Brasília, rode
`vp test run apps/console/src/stripe/stripe.test.tsx`. O teste usa respostas
simuladas. A jornada autenticada e a emissão real ficam fora desta prova.
