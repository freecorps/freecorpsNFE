# Plano no cadastro e etapa de contratação (#780)

> As capturas e vídeos citados aqui saíram da árvore em 17/12/2026 e
> continuam no histórico, em [`dca2026b`](https://github.com/freecorps/freecorpsNFE/tree/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/780).
> `media.sha256` confere qualquer cópia.

Rodada de 12/12/2026 no worktree local, com Convex local (`bun run dev`) e o
navegador do T3 Code, numa sessão nova. Conta e organização sintéticas
("Ana Exemplo", `fluxo@development.invalid`, "Mercado Modelo"), criadas pelo
próprio cadastro. Para a etapa oferecer o pagamento, o catálogo de planos foi
ligado no Convex local e o cartão recebeu uma chave fictícia do Stripe.

## O que foi exercitado

1. `/signup`: Intermediário mensal escolhido no seletor de planos; o código de
   verificação veio de `bun run worktree mail`.
2. `/app?plano=intermediario&ciclo=mensal`: a criação da primeira organização
   diz o plano escolhido e que nada foi cobrado.
3. `/app/mercado-modelo/contratar?plano=intermediario&ciclo=mensal`: a etapa
   de contratação, em 1280 px e em 390 × 844, sem rolagem horizontal
   (`scrollWidth` igual à largura).
4. "Pagar com cartão no Stripe" com a chave fictícia: o Stripe recusou e a
   etapa mostrou "O Stripe não respondeu. Nada foi cobrado por esta
   tentativa".
5. `?cobranca=cancelado`: "Pagamento não concluído. Nada foi cobrado.", com o
   botão de pagar de novo.
6. `?cobranca=retorno`: "Esperando a confirmação do Stripe…", com "Conferir
   pagamento" livre e o link para Uso e plano.

## Capturas

| Captura                             | O que mostra                                        |
| ----------------------------------- | --------------------------------------------------- |
| `1-cadastro-1280x820.png`           | Formulário à esquerda e planos à direita.           |
| `2-criar-organizacao-1280x1010.png` | O plano escolhido lembrado antes de criar.          |
| `3-contratacao-1280x820.png`        | Plano, preço de hoje e da renovação, as duas ações. |
| `4-contratacao-390x844.png`         | A mesma etapa no celular.                           |
| `5-retorno-do-stripe-1280x820.png`  | A espera pela confirmação depois do Stripe.         |

![Cadastro](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/780/1-cadastro-1280x820.png)
![Criar organização](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/780/2-criar-organizacao-1280x1010.png)
![Contratação](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/780/3-contratacao-1280x820.png)
![Contratação no celular](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/780/4-contratacao-390x844.png)
![Retorno do Stripe](https://raw.githubusercontent.com/freecorps/freecorpsNFE/dca2026b9079af7e5a6692bb8714d02279fc55f2/docs/v1.0/evidence/780/5-retorno-do-stripe-1280x820.png)

Conclusão: o plano escolhido no cadastro chega à etapa de contratação logo
depois da criação da organização, e cancelado, falha do Stripe e retorno
mostram o estado sem prometer o plano. A página do Stripe e a volta de um
pagamento real não foram vistas: o ambiente local não tem conta Stripe de
teste. A abertura de Uso e plano depois da confirmação está provada em
`apps/console/src/billing/hire.test.tsx`. PNG sem otimização com `oxipng`,
que não estava instalado; o diretório soma cerca de 450 KiB. Hashes em
[media.sha256](media.sha256).
