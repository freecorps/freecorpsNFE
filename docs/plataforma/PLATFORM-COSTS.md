# Custos e capacidade dos planos da plataforma

Este é o modelo de custo que sustenta os preços dos planos. O mantenedor
aprovou o desenho comercial na #429 (27/10/2026): Gratuito permanente,
Intermediário R$ 149/mês, Grande R$ 499/mês e Personalizado por orçamento. Na
#708 (11/12/2026), o plano sem custo virou **Sandbox**, sem Produção, e a
entrada em Produção passou a ser o **Essencial**, de R$ 50,00 por mês, com as
cotas e a capacidade do antigo Gratuito. Abaixo, "Gratuito" é o envelope de
custo desse tamanho de plano e vale para os dois. Cotas, preços e subsídio
estão em [`planCatalog.ts`](../../platform/convex/lib/planCatalog.ts); as
decisões comerciais, em [BILLING.md](BILLING.md).

Os números são hipóteses de planejamento, não custo medido. A
[ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md) retirou o aporte de
custódia que cada plano reservava (#496), e a camada fria da
[ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md) ainda não foi
medida: o modelo trata o banco lógico inteiro como quente. Capacidade e
recuperação continuam condicionadas à #688.

## Rateio do Professional entre produtos

A base de planejamento aprovada é o Convex Professional compartilhado entre
produtos da Freecorps. As franquias do Convex são da equipe, compartilhadas
entre aplicações e ambientes, não de cada organização cliente. Os preços estão
nas páginas do [Convex](https://www.convex.dev/pricing), da
[Cloudflare](https://developers.cloudflare.com/workers/platform/pricing/) e do
[R2](https://developers.cloudflare.com/r2/pricing/); confira a unidade
efetiva (GB comercial ou GiB) no painel ao reconciliar a conta. Workers Paid,
R2 e o plano da zona Cloudflare são produtos distintos.

Distribua a assinatura fixa entre produtos por pesos registrados cuja soma
seja 100%; não cobre a assinatura inteira em cada produto nem a trate como
custo inexistente. Para capacidade, reserve uma parcela por recurso (banco,
arquivos, I/O, saída, chamadas e actions), somando todos os produtos,
desenvolvimento, validação, backups e folga, sem passar da franquia ou do
excedente financiado. O orçamento do Sandbox é parte do orçamento do
freecorpsNFE, não uma parte nova da franquia.

```text
U = consumo dos outros produtos e da carga já admitida
X = consumo adicional avaliado; A = franquia da equipe; p = preço excedente
custo incremental = [max(0, U + X - A) - max(0, U - A)] × p
```

Com a franquia inteira livre, o incremento é zero, mas ainda há custo fixo
rateado e consumo de capacidade.

## Estoque lógico, banco físico e backup

Originais e captura bruta ficam no storage; versões, itens, listagens, uso e
auditoria ficam no banco. `databaseBytes` mede registros com
`getDocumentSize`, sem índices: não é o banco físico faturado nem uma promessa
de quantidade de notas. Limite comercial não autoriza apagar dados ou encurtar
a [guarda](RETENTION.md).

O backup incremental separa o snapshot dos registros dos objetos imutáveis,
com **um bucket e um objeto cifrado por hash**: não são duas cópias
independentes. O snapshot de registros continua recorrente, então separar os
originais não elimina seu I/O nem seu teto global
([backup.md](../operacao/backup.md)). O export completo anterior recopiava
todos os arquivos a cada snapshot: no Free, nem 128 MiB de arquivos cabiam na
franquia de saída. Esses números não medem o caminho incremental.

## Memória de preço dos planos pagos

O script `docs/v1.0/evidence/429/costs/paid-plans.mjs`, que roda com Node
22.18 ou mais recente e as dependências locais instaladas, fica nos recibos
do repositório arquivado, privado, e não está neste repositório. Ele importa o
catálogo TypeScript, sem rede nem dados reais, e é anterior à ADR 0014: os
saldos sem o aporte foram refeitos à mão a partir da saída dele.

### Hipóteses e arquitetura

Câmbio de planejamento de R$ 6,50/US$ na base e R$ 7,50 no estresse; 15% do
preço bruto deduzidos como tributos e pagamento, sem afirmar alíquota real;
25% de contingência na infraestrutura; nenhuma franquia compartilhada
descontada outra vez por cliente.

| Orçamento interno mensal                          | Sandbox e Essencial | Intermediário |  Grande |
| ------------------------------------------------- | ------------------: | ------------: | ------: |
| Chamadas Convex, incluindo internas e reatividade |              10 mil |       100 mil | 500 mil |
| Actions                                           |           0,25 GB-h |        5 GB-h | 20 GB-h |
| I/O da aplicação, além do backup                  |                1 GB |         10 GB |   20 GB |
| E-mails                                           |                  10 |           100 |     500 |
| Runner e logs, US$                                |                0,20 |          1,00 |    3,00 |
| Suporte-alvo, R$                                  |                   0 |            12 |      50 |
| Fixo rateado, R$                                  |                   2 |            10 |      30 |

São envelopes para medir, sem cotas secretas que impeçam a entrega anunciada.
Suporte não foi medido, e o orçamento pequeno não prova nenhuma meta de
resposta.

### Resultado condicional com um bucket

| Resultado mensal, R$ salvo indicação                |     Sandbox | Essencial | Intermediário | Grande |
| --------------------------------------------------- | ----------: | --------: | ------------: | -----: |
| Infraestrutura, US$                                 |        1,58 |      1,58 |          7,01 |  23,14 |
| Operação na base, com contingência, suporte e fixos |       14,83 |     14,83 |         78,94 | 268,00 |
| Operação em estresse                                |      16,80* |    16,80* |         87,70 | 296,93 |
| Receita após 15% de deduções                        | Sem receita |     42,50 |        126,65 | 424,15 |
| Saldo em estresse                                   |      -16,80 |     25,70 |         38,95 | 127,22 |
| Margem em estresse                                  | Sem receita |     51,4% |         26,1% |  25,5% |

*O custo exato é R$ 16,8030583304. O catálogo reserva R$ 17,00 de subsídio
mensal ao Sandbox, e o script compara antes de arredondar. O Essencial tem o
mesmo envelope de custo do antigo Gratuito e não recebe subsídio; sua coluna é
aritmética sobre os valores acima.

As metas pagas são 25% de margem na base e 20% no estresse. Não são margens
medidas nem lucro auditado. As margens caem abaixo da meta se o snapshot
serializado, o I/O da aplicação ou o suporte dobrarem; amplificação física do
banco e uma segunda cópia independente passam. Não reduza retenção,
snapshots ou requisitos de restauração para fazer a margem passar.

### Guarda enquanto a conta está ativa

Pela ADR 0014, a Freecorps guarda XML e PDF por 5 anos, contados da emissão,
enquanto a organização está ativa. No fim da conta, os documentos fiscais
saem depois da janela de exportação, e o custo deixa de crescer com
organizações paradas ou encerradas. Por isso não há pacote frio nem aporte a
financiar. Ficam fora do modelo a camada fria por idade da nota, o crescimento
do estoque de uma organização ativa ao longo dos 5 anos e os registros
guardados depois do encerramento ([RETENTION.md](RETENTION.md)).

### Subsídio, adesão, upgrade e Personalizado

O Sandbox recebe no máximo 10% da margem positiva recebida após custos e
provisões, dentro da capacidade financiada: com os R$ 17,00, quatro
Intermediários na base ou dois Grandes cobrem um Sandbox. Sem verba prévia,
novas vagas são zero. Conserve 30% de folga operacional e limite vagas pelo
menor orçamento de caixa, banco, arquivos, tráfego e backup.

Adesão e upgrade cobram a mensalidade ou a diferença integral porque liberam a
franquia inteira; não presuma que o cliente ficará mais meses. O Personalizado
é orçado por escopo, sem piso público; como referência interna,
`máximo(custo_base / 0,60, custo_estresse / 0,65)` preserva as metas sob 15% de
deduções.

## Cobrança da mensalidade

As tarifas do cartão nacional e do Stripe Billing ficam perto de 5% da
mensalidade, e o upgrade é cobrança avulsa, sem Billing. Cabem na dedução de
15% acima, que soma tributos e pagamento; a parcela de tributos não foi
medida. A fatura do Stripe não é NFS-e
([BILLING.md](BILLING.md#tarifas-e-tratamento-fiscal)).

## Condições para habilitar o catálogo

O catálogo depende de quatro valores que `plans:configure` grava em
`platformPlanSettings` com evidência: o estoque de arquivos e o de banco
reservados por todas as admissões, a verba mensal do Sandbox e a janela de
admissão ([BILLING.md](BILLING.md#janela-de-admissão)). Eles saem da parcela
da franquia e do caixa que o freecorpsNFE reserva, com a folga de 30% e sem
contar a mesma franquia duas vezes. A janela é revista no fim dela.

O contador lógico não substitui a reconciliação com o banco físico e a fatura.
Spending limits e usage limits do provedor são a última proteção, não
isolamento entre clientes: podem interromper o deployment inteiro.
