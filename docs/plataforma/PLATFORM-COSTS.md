# Custos e capacidade dos planos da plataforma

A medição de 31/10/2026 da #557 acrescenta
medições reais do formato 1, tamanho do ZIP e da cifra, bytes enviados e tempo
de exportação. O modelo reproduzível separa observação de projeção e mantém
custo total atribuível ao backup e economia incremental como desconhecidos.
As capturas posteriores confirmam Workers Paid e R2 Paid, além de totais e
desconto exibidos pela Blacksmith. Ainda faltam consumo e cobrança por período
para conciliar a parcela do backup; o plano Convex não foi confirmado.
Na continuação desta entrega, o mantenedor dispensou aprofundar essa
conciliação porque os valores dos planos da plataforma já foram decididos.
Isso encerra essa frente no escopo solicitado, sem afirmar custo real ou
economia incremental ainda não medidos e sem alterar os preços.
A capacidade e a recuperação continuam condicionadas à
#688.

Revisão de 27/10/2026 para a #429. O mantenedor aprovou o redesenho de produto
e comercial: Gratuito permanente, Intermediário R$ 149/mês, Grande R$ 499/mês,
Personalizado por orçamento sem piso público, sem implantação obrigatória e
consultoria opcional a R$ 180/h. A [tabela](PLATFORM-PLAN-PROPOSAL.md) substitui
a antiga referência assistida. **O catálogo fica desligado e os preços não
são ofertados enquanto faltarem a margem medida e os quatro valores de
[Condições para habilitar o catálogo](#condições-para-habilitar-o-catálogo),
que a #35 configura.**

Em 09/12/2026, a [ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md)
trocou a guarda depois do fim da conta pela guarda enquanto a organização
está ativa e retirou o aporte de custódia que cada plano reservava na entrada:
R$ 60 no Gratuito, R$ 108 no Intermediário e R$ 280 no Grande. A
[#496](https://github.com/freecorps/freecorpsNFE/issues/496) tirou o aporte do
catálogo e da admissão. Saíram desta memória a amortização do aporte, o pacote
frio, a transição e a custódia fria de organizações abertas da
[ADR 0009](../adr/0009-custodia-fria-de-organizacoes-abertas.md). A conta
anterior fica na [versão de 09/12/2026](https://github.com/freecorps/freecorpsNFE/blob/ba4a29268826c19b9693ce877e788c8150398fde/docs/plataforma/PLATFORM-COSTS.md).

Em 11/12/2026, o dono do projeto decidiu, na
[#708](https://github.com/freecorps/freecorpsNFE/issues/708), que o plano
sem custo passa a se chamar **Sandbox** e deixa de incluir a Produção, e que a
entrada em Produção é o **Essencial**, de R$ 50,00 por mês, com as cotas e a
capacidade do antigo Gratuito. As menções abaixo a "Gratuito" são o
envelope de custo desse tamanho de plano e valem para os dois: o Sandbox segue
subsidiado (R$ 17,00), e o Essencial paga o próprio custo (conta em
[Resultado condicional com um bucket](#resultado-condicional-com-um-bucket)).
Os textos datados acima ficam como foram escritos.

Em 29/10/2026, o dono do projeto decidiu reduzir o banco quente em vez de
espaçar o backup: o conteúdo derivado do XML vai para blobs imutáveis, e as
notas de organizações ativas ficam quentes por 3 meses no Gratuito e 12 nos
pagos, depois em camada fria. Decidiu também 5 empresas no Intermediário, o
plano anual, ligado só depois da fase E da ADR, e, no Gratuito, 100 notas
novas por mês em Produção, somando importação e captura, com a cota de teste
de hoje no Sandbox
([ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md), decisões 4,
9, 10 e 11). O modelo
será refeito depois da medição. A B4 já grava também o blob compactado, mas
mantém o conteúdo no banco; leitores, migração e remoção dos campos ainda
estão pendentes. O texto abaixo conserva o cenário de banco lógico inteiro
quente e suas hipóteses, sem medir a economia final da ADR 0010.

O modelo importa cotas, preços e subsídio de
[`planCatalog.ts`](../../platform/convex/lib/planCatalog.ts). A redução de preço
acompanha banco lógico de 32/64/256 MiB, arquivos de 128/512/2.048 MiB,
suporte-alvo de R$ 0/12/50, rateio de R$ 2/10/30 e I/O da aplicação de
1/10/20 GB. Não se aplicam os preços novos às cotas ou ao suporte antigos.

Convex Professional compartilhado entre produtos é a base de planejamento
aprovada pelo mantenedor. Não foram consultados fatura, painel, quantidade de
assentos, região nem saldo compartilhado. Esta revisão usa as fontes de preços
já conferidas no repositório e não alterou assinatura ou configuração remota.
A [comparação comercial](PLATFORM-MARKET-COMPARISON.md) usa unidades diferentes
e não prova equivalência de volume nem aceitação dos preços.

## Preços publicados

Valores em US$, consultados em 27/10/2026. As franquias Convex são da equipe,
compartilhadas entre aplicações e ambientes, não de cada organização cliente.
GB comercial e GiB da cota não são intercambiáveis: os cálculos usam
1 GB = 1.000.000.000 bytes e 1 GiB = 1.073.741.824 bytes. Conferir a unidade
efetiva no painel ao reconciliar a conta.

| Recurso Convex     | Free/Starter: franquia; excedente Starter | Professional: franquia; excedente |
| ------------------ | ----------------------------------------- | --------------------------------- |
| Assinatura         | US$ 0; Starter cobra consumo adicional    | US$ 25 por desenvolvedor/mês      |
| Banco, com índices | 0,5 GB; US$ 0,22/GB-mês                   | 50 GB; US$ 0,20/GB-mês            |
| Arquivos e backups | 1 GB; US$ 0,033/GB-mês                    | 100 GB; US$ 0,03/GB-mês           |
| I/O do banco       | 1 GB/mês; US$ 0,22/GB                     | 50 GB/mês; US$ 0,20/GB            |
| Saída de dados     | 1 GB/mês; US$ 0,132/GB                    | 50 GB/mês; US$ 0,12/GB            |
| Chamadas           | 1 milhão/mês; US$ 2,20/milhão             | 25 milhões/mês; US$ 2/milhão      |
| Actions            | 20 GB-h/mês; US$ 0,33/GB-h                | 250 GB-h/mês; US$ 0,30/GB-h       |

Fontes: [preços Convex](https://www.convex.dev/pricing) e
[limites e abrangência](https://docs.convex.dev/production/state/limits).
Free impõe limites; Starter permite excedentes faturados. Professional também
não é ilimitado. Outras regiões têm multiplicador de 1,3 nos recursos.
Busca tem medição própria; não presumir que está dentro da franquia de banco.

| Serviço efetivamente usado | Referência de preço e implicação                                                                                                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cloudflare Workers         | Paid: US$ 5/mês, 10 milhões de requisições e 30 milhões de ms CPU; adicionais de US$ 0,30/milhão de requisições e US$ 0,02/milhão de ms. Assets estáticos não equivalem a chamadas dinâmicas. [Fonte](https://developers.cloudflare.com/workers/platform/pricing/) |
| Cloudflare R2 Standard     | 10 GB-mês incluídos; US$ 0,015/GB-mês adicional. Operações A: 1 milhão incluído, depois US$ 4,50/milhão; B: 10 milhões, depois US$ 0,36/milhão. Saída gratuita. Há arredondamento por unidade faturável. [Fonte](https://developers.cloudflare.com/r2/pricing/)    |
| Cloudflare Email Sending   | No Workers Paid, 3.000 envios/mês incluídos, depois US$ 0,35/mil. Destinatários arbitrários exigem Paid. Não acrescentar uma assinatura Resend: o código usa Cloudflare. [Fonte](https://developers.cloudflare.com/email-service/platform/pricing/)                |
| GitHub Actions             | Runner padrão `ubuntu-24.04`: gratuito e sem limite de minutos em repositório público, desde 09/11/2026 para todos os jobs, backup incluído. Antes, Blacksmith a US$ 0,004/min. [Fonte](https://docs.github.com/en/actions/concepts/billing-and-usage)             |

Cloudflare Pro de zona, Workers Paid e R2 são produtos distintos. Não inferir
que uma assinatura cobre todos. Domínio, suporte humano, cobrança, impostos,
logs, CI, consulta cadastral e eventuais serviços contratados entram no custo
total conforme suas faturas. Nenhuma compra ou mudança de assinatura foi feita.

## Rateio do Professional entre produtos

A assinatura fixa da empresa é `US$ 25 × desenvolvedores faturáveis/mês`.
Distribuir esse total entre produtos por pesos de orçamento registrados cuja
soma seja 100%; não cobrar a assinatura inteira em cada produto nem tratá-la
como custo inexistente. A soma das parcelas precisa reconciliar com a fatura.
Não foi escolhido um peso para o freecorpsNFE sem conhecer os demais produtos.

Para capacidade, reservar uma parcela por recurso: banco, arquivos, I/O,
saída, chamadas e actions. Somar os orçamentos de todos os produtos, incluindo
desenvolvimento, validação, backups e folga, sem exceder a franquia corporativa
ou o excedente explicitamente financiado. O orçamento do gratuito é uma parte
do orçamento do freecorpsNFE; não é uma parte nova da franquia da equipe.

Para estimar o incremento de um recurso, usar:

```text
U = consumo dos outros produtos e da carga já admitida
X = consumo adicional avaliado; A = franquia da equipe; p = preço excedente
custo incremental = [max(0, U + X - A) - max(0, U - A)] × p
```

Exemplo só de saída de dados: o cenário de 128 MiB em arquivos gera
24,15919104 GB/mês nas hipóteses do modelo. Com 40 GB já consumidos pelos
demais produtos, o incremento é US$ 1,70; com 50 GB já consumidos, US$ 2,90.
Com a franquia inteira livre, seria zero de excedente, mas ainda haveria
custo fixo rateado e consumo de capacidade. Esses exemplos não medem tráfego
real nem incluem banco, suporte ou os outros recursos.

Os cenários isolados abaixo continuam úteis para comparar provedores, mas
não autorizam dedicar todos os 50 GB de saída ou 100 GB de arquivos do
Professional ao gratuito. O limite de 1 GiB do formato 1 do nosso runner de backup também
continua existindo após uma mudança de assinatura.

## Estoque lógico, banco físico e backup

Originais e captura bruta/expandida ficam no storage; versões, itens, listagens,
uso e auditoria ficam no banco. `bytes` de entrada não limita o estoque acumulado.
A [retenção](RETENTION.md) conserva originais enquanto a organização existe.
Limite comercial não autoriza apagar dados ou encurtar a guarda.

O guard lógico usa `getDocumentSize`, incluindo campos de sistema nos registros
contabilizados, sem índices. Inventário e cobertura de tabelas precisam ser
conferidos. A fatura depende de armazenamento físico e outros recursos; a
medição lógica não é substituto. Os 64 MiB do Intermediário não garantem uma
quantidade de notas. A fixture do ensaio #79
mediu 9.596 bytes lógicos por documento mais versão, excluindo itens, índices,
listagens e outras tabelas. Não extrapolar esse número para a oferta.

O caminho anterior exporta banco e storage completos a cada 12 horas, conservando
28 snapshots por 14 dias no R2. A [cobrança de backup Convex](https://docs.convex.dev/database/backup-restore#how-are-they-priced)
inclui leituras e ZIP. Os cálculos contam o download do ZIP como saída adicional,
hipótese conservadora ainda a medir. O limite de 1 GiB do snapshot é global;
a falha após exportar já pode ter consumido recursos. Exports temporários de
clientes também amplificam esse caminho. `model.mjs` abaixo preserva essa
referência anterior, sem afirmar que é medição do caminho incremental.

A implementação incremental da #429 separa o snapshot dos registros dos objetos
imutáveis, elimina partes temporárias do conjunto restaurável e usa manifesto,
hash e cifra. Há **um bucket e um objeto por hash**, sem duas cópias independentes.
A habilitação no bucket real ainda precisa de evidência. O snapshot de
registros continua recorrente; separar os originais não elimina seu I/O, sua
serialização nem seu teto global. O executor do [arquivo econômico](../operacao/arquivo-economico.md)
está no código, com o gate desligado. Pela
[ADR 0014](../adr/0014-guarda-so-com-a-conta-ativa.md), ele
perde a função de guarda depois do encerramento e de organização aberta
parada; o que sobra dele se decide na
[#498](https://github.com/freecorps/freecorpsNFE/issues/498). Os custos
abaixo não contam com ele.

## Referência anterior: export completo reproduzível

O modelo (`docs/v1.0/evidence/429/costs/model.mjs`) fica nos recibos do
repositório arquivado, privado, e não está neste repositório. O script é
local, não consulta serviços e confere âncoras aritméticas. O resultado é um teste de
sensibilidade de **arquivos e backup**, não o custo completo nem um teto.

Para um estoque constante durante um mês de 30 dias:

```text
F = arquivos vivos em GB; Z = ZIP completo em GB; D = linhas de banco em GB
60 = exports/mês; 28 = cópias externas retidas
saída modelada do Convex = 60 × (F + Z da geração + Z do download)
I/O de backup do banco = 60 × D, além do I/O da aplicação
storage Convex modelado = F + 2 × Z (duas cópias nativas assumidas)
storage R2 modelado = 28 × Z
custo do recurso = max(0, uso total da equipe - franquia) × preço
```

No cálculo, `Z = F`, sem compressão e sem banco, com duas cópias nativas
retidas apenas como hipótese. O produto limita Free/Starter a dois backups
por deployment, mas isso não comprova a retenção dos exports CLI. Não há
evidência da quantidade atual de exports retidos nem de backup nativo
periódico configurado. Usar tamanho real, medição de tráfego e tempo de
retenção no orçamento final. O script inclui sensibilidades de ZIP a 25%
e sem saída adicional de download para expor o impacto dessas hipóteses.

Os cenários usam as franquias inteiras da equipe uma só vez e consumo anterior
zero. Não conceder essa mesma sobra a cada cliente numa planilha separada.
Excluem banco/índices/I/O, chamadas, actions, downloads do cliente, exports,
busca, e-mail excedente, operações R2, runner, suporte e tributos.

| Estoque hipotético ao atingir o marco                                   | Arquivos GB | Saída GB/mês | Starter: arquivos + backup US$/mês | Professional: arquivos + backup US$/mês |
| ----------------------------------------------------------------------- | ----------: | -----------: | ---------------------------------: | --------------------------------------: |
| Gratuito anterior, 1 organização, 1 mês cheio nos dois ambientes        |        2,15 |       386,55 |                              51,84 |                                   41,15 |
| Gratuito anterior, 1 organização, 12 meses cheios                       |       25,77 |     4.638,56 |                             625,36 |                                  561,31 |
| Gratuito anterior, 10 organizações, 12 meses cheios                     |      257,70 |    46.385,65 |                           6.256,34 |                                5.688,56 |
| 64 MiB/mês por ambiente, sem teto de estoque, 1 organização em 12 meses |        1,61 |       289,91 |                              38,80 |                                   29,33 |
| Estoque limitado a 128 MiB totais, 1 organização                        |        0,13 |        24,16 |                               3,06 |                                    0,00 |
| Estoque limitado a 128 MiB totais, 10 organizações                      |        1,34 |       241,59 |                              32,28 |                                   23,41 |
| Pago anterior, 1 organização, 12 meses cheios                           |      128,85 |    23.192,82 |                           3.128,01 |                                2.839,71 |

São custos mensais para **manter o estoque já atingido**, não a soma das
faturas dos meses anteriores. No cenário Professional, somar US$ 25 por
desenvolvedor; em ambos, somar Workers Paid de US$ 5 se contratado. Um zero
significa caber na franquia hipoteticamente livre, não custo econômico zero.

Exceto a linha de 128 MiB de uma organização, esses ZIPs excederiam o limite
do caminho completo. As linhas são extrapolações de capacidade caso o backup
conseguisse continuar; nesse caminho o runner falharia após exportar. Não são projeções
de operação saudável. Mesmo com ZIP a 25%, a segunda linha fica em US$ 309,82
Starter ou US$ 274,88 Professional, antes dos demais custos.

Oito organizações com 128 MiB já ocupam 1 GiB só em arquivos: com `Z = F`,
não sobra nada no snapshot completo para banco, temporários ou clientes pagos.
Esse número não é uma autorização de oito vagas; com a folga operacional e
os demais dados, a capacidade real é menor e precisa ser medida.

No Free, a linha de 128 MiB **não cabe**: os 24,16 GB de saída modelados
superam a franquia de 1 GB. Com `Z = F` e o backup completo, essa franquia só
comporta cerca de 5,56 MB de arquivos estáveis (`1 GB / 180`), antes de
banco, aplicação e qualquer outro projeto. Isso não é tamanho máximo de
arquivo: é o estoque constante hipotético que a franquia de tráfego consegue
recopiar. Com ZIP a 25%, seriam cerca de 11,11 MB. O Free não sustenta a
promessa anterior; habilitar Starter apenas troca interrupção por cobrança,
sem resolver o limite de 1 GiB do formato 1 do runner nem financiar usuários gratuitos.

Também há um problema de banco independente: 100 mil documentos da fixture
já somam 0,96 GB lógicos nas duas tabelas medidas, acima dos 0,5 GB Free,
antes de seus índices e das demais tabelas. Os 100 GB de arquivos Professional
não são 100 GB de banco nem 100 GB de transferência mensal.

## Memória de preço dos planos pagos

O script `docs/v1.0/evidence/429/costs/paid-plans.mjs`, que roda com Node
22.18 ou mais recente e as dependências locais instaladas, fica nos recibos
do repositório arquivado, privado, e não está neste repositório. Ele importa o
catálogo TypeScript, sem acessar rede ou dados reais, e é anterior à
ADR 0014: lê o aporte que a #496 tirou do catálogo e não foi rodado de novo.
As linhas de operação abaixo são as que ele emitiu, que já não incluíam o
aporte. Saldos e margens sem a amortização foram refeitos à mão a partir
desses valores arredondados ao centavo. A saída do script mantém
`launchReady: false` e `launchReadiness: false`. O catálogo reserva R$ 17,00
para cobrir o custo gratuito exato de R$ 16,8030583304 no cenário de estresse;
o assert compara os valores antes de arredondar a apresentação.

### Hipóteses e arquitetura

As taxas de planejamento são R$ 6,50/US$ na base e R$ 7,50 no estresse, sem
pretensão de representar câmbio atual. Deduzir 15% do preço bruto como hipótese
conjunta de tributos e pagamento, sem afirmar alíquota real. A infraestrutura
recebe 25% de contingência. Nenhuma franquia compartilhada é descontada outra
vez por cliente; o crédito de franquia no modelo é zero.

| Orçamento interno mensal                          | Sandbox e Essencial | Intermediário |  Grande |
| ------------------------------------------------- | ------------------: | ------------: | ------: |
| Arquivos acumulados                               |             128 MiB |       512 MiB |   2 GiB |
| Banco lógico                                      |              32 MiB |        64 MiB | 256 MiB |
| Chamadas Convex, incluindo internas e reatividade |              10 mil |       100 mil | 500 mil |
| Actions                                           |           0,25 GB-h |        5 GB-h | 20 GB-h |
| I/O da aplicação, além do backup                  |                1 GB |         10 GB |   20 GB |
| E-mails                                           |                  10 |           100 |     500 |
| Runner e logs, US$                                |                0,20 |          1,00 |    3,00 |
| Suporte-alvo, R$                                  |                   0 |            12 |      50 |
| Fixo rateado, R$                                  |                   2 |            10 |      30 |

São envelopes para medir, sem cotas secretas que impeçam a entrega anunciada.
O rateio deve reconciliar com a parcela corporativa efetiva, sem multiplicar
assinatura ou capacidade entre produtos. Suporte não foi medido; documentação
e comunidade também consomem trabalho, que deve aparecer no rateio e ser
revisto. O orçamento pequeno não prova a meta de primeira resposta.

O cenário principal estima o caminho incremental de um bucket. Conserva
28 snapshots de registros no R2 e duas cópias temporárias de ZIP no Convex,
ainda como hipótese de custo. Usa uma leitura e uma transferência por novo
original e duas saídas por snapshot, sem compressão. O volume mensal recebido
soma os dois ambientes. Downloads e exports são orçados separadamente.
O estoque temporário médio é o volume exportado dividido por 30, por TTL de
24 horas; não representa o pico, que exige reserva própria.

A amplificação física inicial é 1, uma referência otimista para banco com
índices. Índices aumentam storage faturado, mas não entram no ZIP exportado.
Por isso a sensibilidade física varia o armazenamento, enquanto tamanho
serializado do snapshot e I/O da aplicação têm cenários próprios. Não tratar
a multiplicação de bytes físicos como multiplicação automática de todas as
linhas exportadas. Tampouco presumir que bytes lógicos sejam iguais a JSON/ZIP.
Operações R2 recebem provisão de US$ 0,05 por cópia/mês, sem nova franquia;
objetos pequenos, verificação e restaurações podem excedê-la. Medir esse custo.

### Resultado condicional com um bucket

| Resultado mensal, R$ salvo indicação                |     Sandbox | Essencial | Intermediário | Grande |
| --------------------------------------------------- | ----------: | --------: | ------------: | -----: |
| Infraestrutura, US$                                 |        1,58 |      1,58 |          7,01 |  23,14 |
| Operação na base, com contingência, suporte e fixos |       14,83 |     14,83 |         78,94 | 268,00 |
| Operação em estresse                                |      16,80* |    16,80* |         87,70 | 296,93 |
| Receita após 15% de deduções                        | Sem receita |     42,50 |        126,65 | 424,15 |
| Saldo na base                                       |      -14,83 |     27,67 |         47,71 | 156,15 |
| Saldo em estresse                                   |      -16,80 |     25,70 |         38,95 | 127,22 |
| Margem na base sobre a receita bruta                | Sem receita |     55,3% |         32,0% |  31,3% |
| Margem em estresse                                  | Sem receita |     51,4% |         26,1% |  25,5% |

*O custo exato é R$ 16,8030583304. O catálogo reserva R$ 17,00 de subsídio
mensal (`monthlySubsidyCents`) ao Sandbox; o script compara antes de
arredondar. O Sandbox segue subsidiado: custa R$ 14,83 por mês na base e
R$ 16,80 no estresse, sem receita e sem aporte.

A coluna do Essencial (#708) é aritmética sobre os valores acima, sem rodar de
novo o script: o plano tem as mesmas cotas e a mesma capacidade do antigo
Gratuito, então o envelope de custo é o mesmo, e a receita é R$ 50,00 menos os
15% de deduções (R$ 42,50). O Essencial não recebe subsídio. A tarifa do
cartão nacional do Stripe (3,99% + R$ 0,39, R$ 2,39 sobre R$ 50,00) cabe
dentro dessas deduções. A conta não prova margem: o Essencial guarda a nota
quente por 12 meses, e o modelo mede o banco lógico inteiro quente; a economia
da camada fria e o custo da guarda de 12 meses para esse tamanho seguem sem
medição.

As metas pagas são 25% na base e 20% no estresse. Sem a amortização, o
Intermediário fica R$ 10,46 abaixo do teto de custo da base e R$ 9,15 abaixo
do de estresse; o Grande, R$ 31,40 e R$ 27,42. Antes, com a amortização, as
folgas de estresse eram R$ 0,15 e R$ 4,09. Não são margens medidas, lucro
auditado ou evidência para ligar o catálogo. Os custos de lançamento, churn e
suportes extraordinários precisam de capital e medição próprios.

### Sensibilidade e riscos

As margens abaixo são as do script, que incluíam a amortização, mais a
amortização retirada sobre o preço: 6,04 pontos no Intermediário (R$ 9 sobre
R$ 149) e 4,68 no Grande (R$ 23,33 sobre R$ 499). Como partem de valores
arredondados, podem diferir em 0,1 ponto da conta exata.

| Cenário                                   | Margem de estresse Intermediário | Margem de estresse Grande | Consequência                     |
| ----------------------------------------- | -------------------------------: | ------------------------: | -------------------------------- |
| Um bucket, hipótese-base de recursos      |                            26,1% |                     25,5% | Passa aritmeticamente, sem prova |
| Futuro com duas cópias independentes      |                            25,5% |                     25,1% | Passa                            |
| Banco físico 2 vezes o lógico, só storage |                            26,1% |                     25,4% | Passa                            |
| Banco físico 4 vezes o lógico, só storage |                            25,9% |                     25,2% | Passa                            |
| Banco físico 8 vezes o lógico, só storage |                            25,6% |                     24,8% | Passa                            |
| Snapshot serializado 2 vezes maior        |                            14,8% |                     11,9% | Ambos falham                     |
| I/O da aplicação 2 vezes maior            |                            13,6% |                     18,0% | Ambos falham                     |
| Suporte 2 vezes maior                     |                            18,1% |                     15,5% | Ambos falham                     |

No cenário futuro, cada cópia conserva seus 28 snapshots, totalizando 56.
A segunda cópia viria do R2, sem baixar novamente do Convex; sua implementação,
isolamento e recuperação não existem como prova nesta entrega. A provisão
adicional cobre storage e operações, sem fingir que a cifra em um bucket
seja redundância independente. Não reduzir retenção, quantidade de snapshots
ou requisitos de restauração para fazer a margem passar.

Dobrar o suporte significa R$ 24/R$ 100 mensais por organização, ainda valores
modestos para atendimento humano. As metas de resposta não podem ser ofertadas
com base na planilha. Medir tempo de atendimento e custo das funções reais,
incluindo leituras reativas e falhas, antes de aceitar esses envelopes.
Os cenários variam uma hipótese por vez; riscos combinados podem custar mais.

### Guarda enquanto a conta está ativa

Pela ADR 0014, a Freecorps guarda XML e PDF por 5 anos, contados da emissão,
enquanto a organização está ativa. No fim da conta, os documentos fiscais
saem depois da janela de exportação, e o custo deixa de crescer com
organizações paradas ou encerradas. Por isso não há pacote frio, transição
nem catálogo de custódia a financiar.

O que continua de fora do modelo: a camada fria por idade da nota da
ADR 0010, ainda não medida, o crescimento do estoque de uma organização
ativa ao longo dos 5 anos e o custo dos registros que a Freecorps guarda
depois do encerramento (comerciais, de cobrança, a classe `decision`, os de
acesso e os pedidos de titulares, com os prazos de [RETENTION.md](RETENTION.md)).
Esses registros não foram medidos.

### Subsídio, adesão, upgrade e Personalizado

Reservar ao Sandbox (o antigo Gratuito, que a #708 separou da Produção) no máximo 10% da margem positiva recebida após custos e
provisões, dentro da capacidade realmente financiada. Com os R$ 17,00 do
catálogo, seriam quatro Intermediários na base ou cinco no estresse por
Gratuito; dois Grandes em ambos. Essas relações dependem das hipóteses de
custo e não prometem conversão. Sem verba prévia, novas vagas são zero.
Conservar 30% de folga operacional e limitar vagas pelo menor orçamento de
caixa, banco, arquivos, tráfego e backup.

Adesão paga e upgrade usam mensalidade/diferença integral ao liberar franquia
inteira no mês civil UTC, com opção de começar no próximo mês. O upgrade de
Intermediário para Grande acrescenta R$ 350 de receita bruta e R$ 209,23 de
custo mensal em estresse e conserva o consumo. Não cobrar implantação nem
presumir que o cliente ficará mais meses.

Personalizado e expansões são orçados por escopo, sem piso público. Definir
limites e suporte antes do aceite. Como referência interna,
`máximo(custo_base / 0,60, custo_estresse / 0,65)` preserva as metas sob 15%
de deduções. Consultoria opcional a R$ 180/h não cobre
no modelo a operação indispensável do plano. Os antigos adicionais de
R$ 39/GiB e R$ 129/256 MiB deixam de ser preços de catálogo.

## Cobrança da mensalidade

Tarifas do Stripe Brasil para a cobrança por cartão da #556, consultadas em
28/10/2026 na [página pública](https://stripe.com/br/pricing) e não conferidas
na conta: cartão nacional 3,99% + R$ 0,39, cartão internacional + 2%, Stripe
Billing 0,7% do volume recorrente e contestação recebida R$ 55,00. Reembolso
não devolve as tarifas da cobrança original.

| Por mensalidade, cartão nacional | Cartão | Billing | Total | % do preço |
| -------------------------------- | -----: | ------: | ----: | ---------: |
| Intermediário, R$ 149            |   6,34 |    1,04 |  7,38 |      4,95% |
| Grande, R$ 499                   |  20,30 |    3,49 | 23,79 |      4,77% |

O upgrade de R$ 350 é cobrança avulsa: ≈ R$ 14,36 de cartão, sem Billing, e
eventual tarifa de Invoicing pela fatura pós-compra. Esses valores cabem na
dedução hipotética de 15% da memória acima, que soma tributos e pagamento; a
parcela de tributos não foi medida. Não há Pix: a venda é só pelo cartão
desde 03/11/2026 (#125). Repasse em BRL, com prazo a
conferir na conta. A fatura do Stripe não é NFS-e; a nota da mensalidade sai
pelo processo fiscal próprio da Freecorps ([BILLING.md](BILLING.md#tarifas-e-tratamento-fiscal)).
Nada disso altera `paid-plans.mjs`, que continua com a dedução agregada.

## Condições para habilitar o catálogo

O aceite comercial não liga a política. Sem o aporte, ligar o catálogo na
[#35](https://github.com/freecorps/freecorpsNFE/issues/35) pede quatro
valores, que `plans:configure` grava em `platformPlanSettings` com evidência
([BILLING.md](BILLING.md#janela-de-admissão)):

| Valor                      | Campo              | O que limita                                          |
| -------------------------- | ------------------ | ----------------------------------------------------- |
| Estoque de arquivos        | `filesBytes`       | Soma dos arquivos reservados por todas as admissões   |
| Estoque de banco           | `databaseBytes`    | Soma do banco lógico reservado por todas as admissões |
| Subsídio mensal do Sandbox | `freeMonthlyCents` | Verba mensal total; cada Sandbox reserva R$ 17,00     |
| Janela de admissão         | `admissionsUntil`  | Até quando a primeira reserva e o upgrade são aceitos |

Os três orçamentos saem da parcela da franquia corporativa e do caixa que o
freecorpsNFE reserva, com a folga operacional de 30% e sem contar a mesma
franquia duas vezes. Esses valores ainda não foram escolhidos.

Também conferir todos os caminhos de admissão, ausência de plano, isolamento,
estoque antigo, múltiplas contas gratuitas e orçamento global. O contador
lógico não substitui a reconciliação com o banco físico e a fatura. A
operação de restauração e retenção no R2 real também precisa de prova.
Os gates anteriores de lançamento foram acompanhados na
[#549](https://github.com/freecorps/freecorpsNFE-arquivo/issues/549); a
custódia fria de organizações abertas deixou de ser um deles pela ADR 0014.

A retenção e os direitos de acesso permanecem. Não reduzir segurança, RPO ou
guarda para fechar a conta. Spending limits e usage limits do provedor são
última proteção, não isolamento entre gratuitos e pagantes; podem interromper
o deployment inteiro. A configuração real não foi conferida nem alterada.
Testes do modelo são prova de aritmética, sem atestar custo real, suporte,
restauração ou disponibilidade comercial.
