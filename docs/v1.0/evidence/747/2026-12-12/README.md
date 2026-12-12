# Conexão Stripe com eventos reais do Stripe Sandbox

Ensaio da [#747](https://github.com/freecorps/freecorpsNFE/issues/747) em
12/12/2026: cobranças criadas no modo de teste do Stripe, eventos assinados
entregues pelo `stripe listen` ao Convex local do worktree e emissão NFS-e
pelo transporte simulado, sem fisco. Roteiro, cenários e limites em
[STRIPE.md](../../../../plataforma/STRIPE.md#ensaio-com-o-stripe-sandbox).

| Campo            | Valor                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| Operador         | Agente de código, com a autorização do mantenedor na sessão                                       |
| Código           | `30732cfa`: `main` em `d3f21d1f` (com a #775 e a #776) e os commits desta PR, sem alteração local |
| Backend          | Convex local anônimo do worktree, `PRODUCT_ENV=sandbox`, `FISCAL_ENV=disabled`                    |
| Transporte       | `simulated` em todas as emissões                                                                  |
| Stripe           | Sandbox de teste, CLI 1.56.1; API `2026-11-18.endive` na escuta e nos eventos conferidos          |
| Entregas         | 18 eventos encaminhados pela escuta, todos com 200                                                |
| Clientes         | Fictícios, endereço em Toronto, CAD; tax id `ca_bn` fictício                                      |
| Empresa emissora | Fictícia, CNPJ de exemplo com dígitos válidos, Simples (ME/EPP)                                   |

[`report.json`](report.json) é a saída do roteiro: para cada cenário, o
resultado, o esperado (`expected`) e se bateu (`ok`). Ids do Stripe e da
plataforma, números de fatura e o segredo da escuta viram rótulos `[id:…]`
antes da gravação; a conferência final do arquivo não achou id do Stripe,
`whsec_`, `acct_` nem número de fatura.

## Resultado

Os 13 cenários deram o resultado esperado, afirmado pelo próprio roteiro:

- **Assinatura** de CAD 300,00 com cupom de 10% recorrente: `invoice.paid`
  de CAD 270,00 virou nota `authorized`, competência 2026-10, data da fatura
  28/10 e cotação simulada do dia útil anterior. O tomador saiu com a linha 2
  do endereço no complemento e o bairro `N/A`. O `invoice_payment.paid` saiu
  no mesmo segundo e ficou `PAYMENT_LINKED`.
- **Renovação** pelo relógio de teste: CAD 270,00, competência 2026-11.
- **Troca de plano** com `always_invoice`: uma fatura de CAD 179,50 com duas
  linhas (crédito e cobrança proporcionais), emitida pelo valor líquido.
- **Reentrega** da renovação por `stripe events resend`, encaminhada pela
  escuta com 200, e pelo mesmo evento relido da API e assinado de novo: uma
  linha só, três emissões antes e depois.
- **Estornos** de CAD 50,00 e do restante, com `refundPolicy` `notify`:
  `PARTIAL_REFUND`, depois `CANCEL_SUGGESTED`; a nota segue `authorized`.
- **Fatura zerada** por cupom de 100%: `ignored` com `ZERO_AMOUNT`.
- **Sem tax id, `hold`**: `pending_data` com `nif` faltando; completada por
  `stripe.completeEvent`, uma emissão nova, com o complemento e o bairro
  digitados; segunda liberação e "Tentar novamente" recusados com
  `STRIPE_EVENT_NOT_RELEASABLE`.
- **Sem tax id, `not_required`**: nota com `nifAbsence` 2.
- **Estorno total antes da ligação**: na fatura avulsa o
  `invoice_payment.paid` saiu 28 s depois do `invoice.paid`. O estorno,
  pedido logo depois do pagamento, foi recebido antes da ligação
  (`refundBeforeLink: true`) e terminou `CANCEL_SUGGESTED`, com a nota
  `authorized`.
- **Produto fora do escopo** (#776): `ignored` com `OUT_OF_SCOPE`. As cinco faturas conferidas (assinatura, renovação,
  ajuste proporcional, avulsa do `hold` e a de fora do escopo) trouxeram o
  produto em `pricing.price_details.product`.
- **Checkout avulso** (`stripe trigger`) com só as faturas ligadas: `ignored`
  com `TRIGGER_DISABLED`, nenhuma emissão nova.

## Achados das execuções do dia

- Antes da #775, a linha 2 do endereço ia para o bairro da DPS e o
  complemento ficava vazio (#744). A rodada final, já com a #775, afirma o
  complemento.
- A empresa fictícia não optante teve as exportações de dezembro recusadas
  com `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`, o limite documentado do Ato
  Conjunto 4/2026 para o subitem 1.05. O ensaio passou a usar uma empresa do
  Simples.
- A ligação da fatura avulsa chegou de 18 a 60 segundos depois do pagamento.
  Numa execução ela chegou antes do estorno; o roteiro decide a ordem pelo
  `receivedAt` das linhas e espera a ligação por até 5 minutos.
- O Stripe CLI escreve o id da conta no stderr. O roteiro captura essa saída
  e nunca a imprime.

## Fora do ensaio

Endpoint do painel do Stripe para o hospedado, autorização no fisco, venda
nacional em BRL, `refundPolicy` `cancel`, disputas, estorno de cobrança ainda
retida, escopo misto ou desconhecido e Checkout pago pela página do Stripe
([O que não está provado](../../../../plataforma/STRIPE.md#o-que-não-está-provado)).
