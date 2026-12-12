# Conexão Stripe com eventos reais do Stripe Sandbox

Ensaio da [#747](https://github.com/freecorps/freecorpsNFE/issues/747) em
12/12/2026: cobranças criadas no modo de teste do Stripe, eventos assinados
entregues pelo `stripe listen` ao Convex local do worktree e emissão NFS-e
pelo transporte simulado, sem fisco. Roteiro, cenários e limites em
[STRIPE.md](../../../../plataforma/STRIPE.md#ensaio-com-o-stripe-sandbox).

| Campo            | Valor                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------- |
| Operador         | Agente de código, com a autorização do mantenedor na sessão                                 |
| Código           | `main` em `48828067` (com a #776) mais o roteiro desta PR, ainda sem commit (`dirty: true`) |
| Backend          | Convex local anônimo do worktree, `PRODUCT_ENV=sandbox`, `FISCAL_ENV=disabled`              |
| Transporte       | `simulated` em todas as emissões                                                            |
| Stripe           | Sandbox de teste, CLI 1.56.1; API `2026-11-18.endive` na escuta e em todos os eventos       |
| Entregas         | 18 eventos encaminhados, todos com 200                                                      |
| Clientes         | Fictícios, endereço em Toronto, CAD; tax id `ca_bn` fictício                                |
| Empresa emissora | Fictícia, CNPJ de exemplo com dígitos válidos, Simples (ME/EPP)                             |

[`report.json`](report.json) é a saída do roteiro: estados, códigos, valores,
datas e o tomador de cada emissão. Ids do Stripe (conta, clientes, faturas,
eventos), número da fatura e o segredo da escuta não entram nele; o roteiro
substitui o que encontra e a conferência final do arquivo não achou nenhum.

## Resultado

Os 13 cenários passaram. O que cada um observou, com o detalhe no relatório:

- **Assinatura** de CAD 300,00 com cupom de 10% recorrente: `invoice.paid`
  de CAD 270,00 virou nota `authorized`, competência 2026-10, data da fatura
  28/10 e cotação simulada do dia útil anterior. O `invoice_payment.paid`
  chegou antes e ficou `PAYMENT_LINKED`.
- **Renovação** pelo relógio de teste: CAD 270,00, competência 2026-11.
- **Troca de plano** com `always_invoice`: uma fatura de CAD 179,50 com duas
  linhas (crédito e cobrança proporcionais), emitida pelo valor líquido.
- **Reentrega** da renovação por `stripe events resend` e pelo mesmo corpo
  assinado de novo: 200, uma linha só, três emissões antes e depois.
- **Estornos** de CAD 50,00 e do restante, com `refundPolicy` `notify`:
  `PARTIAL_REFUND`, depois `CANCEL_SUGGESTED`; a nota segue `authorized`.
- **Fatura zerada** por cupom de 100%: `ignored` com `ZERO_AMOUNT`.
- **Sem tax id, `hold`**: `pending_data` com `nif` faltando; completada por
  `stripe.completeEvent`, uma emissão com o complemento e o bairro
  digitados; segunda liberação e "Tentar novamente" recusados com
  `STRIPE_EVENT_NOT_RELEASABLE`.
- **Sem tax id, `not_required`**: nota com `nifAbsence` 2.
- **Produto fora do escopo** (#776): `ignored` com `OUT_OF_SCOPE`.
- **Estorno total antes da ligação**: na fatura avulsa o
  `invoice_payment.paid` saiu 38 s depois do `invoice.paid`; o estorno chegou
  antes dele com `NO_ISSUANCE` e passou a `CANCEL_SUGGESTED` quando a ligação
  chegou.
- **Checkout avulso** (`stripe trigger`) com só as faturas ligadas: `ignored`
  com `TRIGGER_DISABLED`, nenhuma emissão.

## Achados

- A linha 2 do endereço vai para o bairro da DPS na exportação automática, e o
  complemento fica vazio. É a #744, com a correção na #775, ainda aberta
  durante o ensaio.
- Na primeira execução, a empresa fictícia não optante teve as exportações de
  dezembro recusadas com `ISSUANCE_EXPORT_IBSCBS_UNSUPPORTED`, o limite
  documentado do Ato Conjunto 4/2026 para o subitem 1.05. O ensaio passou a
  usar uma empresa do Simples.
- Em execuções anteriores, a ligação da fatura avulsa chegou entre 18 e 55
  segundos depois do pagamento. A primeira versão do roteiro encerrava a escuta
  antes, e o estorno ficava `NO_ISSUANCE`; o roteiro agora espera a ligação.

## Fora do ensaio

Endpoint do painel do Stripe para o hospedado, autorização no fisco, venda
nacional em BRL, `refundPolicy` `cancel`, disputas e Checkout pago pela página
do Stripe ([O que não está provado](../../../../plataforma/STRIPE.md#o-que-não-está-provado)).
