# Ativação da conexão Stripe

O Chromium abriu o guia isolado com empresa e conexão sintéticas, sem sessão
autenticada, com gravação simulada. O guia usa a versão Git `9656eae9` do
arquivo `stripe-setup.tsx`. A repetição com a versão `17303673` produziu
as mesmas oito imagens, pixel a pixel. A largura do documento
coincidiu com a da janela e o axe não apontou violações no guia. A medição
também passou com o componente anterior da base `76889b69`. No celular,
a URL tem rolagem dentro do próprio bloco e botão de cópia.

| Ambiente | Largura | Claro                              | Escuro                             |
| -------- | ------- | ---------------------------------- | ---------------------------------- |
| Sandbox  | 375 px  | [Claro](sandbox-375-light.png)     | [Escuro](sandbox-375-dark.png)     |
| Sandbox  | 1440 px | [Claro](sandbox-1440-light.png)    | [Escuro](sandbox-1440-dark.png)    |
| Produção | 375 px  | [Claro](production-375-light.png)  | [Escuro](production-375-dark.png)  |
| Produção | 1440 px | [Claro](production-1440-light.png) | [Escuro](production-1440-dark.png) |

Em Produção, Enter no primeiro segredo só disparou a gravação simulada após
marcar a confirmação com Espaço. No Sandbox, Enter bastou. Os testes em
`apps/console/src/stripe/stripe.test.tsx` cobrem também a reativação e a
leitura do resultado da DPS. Nenhum teste contatou o Stripe ou o fisco.
