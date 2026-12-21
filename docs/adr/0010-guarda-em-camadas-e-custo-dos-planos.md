# Guarda em camadas e custo dos planos

Data: 29/10/2026 · Status: **Aceita** pelo dono do projeto,
nas onze decisões da seção [Decisão](#decisão), tomadas em sessão de
trabalho em 29/10/2026 e registradas na
[#642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642). As decisões 9,
10 e 11 resolvem as antigas pendências 4, 5 e 6 e estão no
[comentário da #642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642#issuecomment-6510521089) que as registra. As
[Pendências do dono](#pendências-do-dono) que restam não estão decididas.
Desde 09/11/2026 o Pix assistido não está mais no código (#125): o cartão é a
única forma de pagamento, e as menções ao Pix abaixo ficam só como registro da
decisão ([BILLING.md](../plataforma/BILLING.md)).

Esta ADR complementa a [ADR 0009](0009-custodia-fria-de-organizacoes-abertas.md);
as decisões 5 e 6 a ajustam. A emenda da
[#643](https://github.com/freecorps/freecorpsNFE-arquivo/pull/643) diz que a PR 6 da
série da 0009 reidrata só a janela quente e que a capacidade conta só a
janela; esta ADR substitui esses dois pontos (decisão 5). Ela substitui
também a atribuição às PRs 4 e 6 da referência por hash aos objetos frios
(decisão 6). O texto da 0009 será alinhado pela
[#644](https://github.com/freecorps/freecorpsNFE-arquivo/pull/644), PR da série da
0009 (acesso com organização arquivada). O estado de cada fase está em
[Fases](#fases). Até cada fase ser publicada e provada, valem
[RETENTION.md](../plataforma/RETENTION.md), [backup.md](../operacao/backup.md),
[BILLING.md](../plataforma/BILLING.md) e
[PLATFORM-COSTS.md](../plataforma/PLATFORM-COSTS.md) como estão.

## Contexto

**Quanto ocupa uma nota.** Em 29/10/2026, com autorização do dono, uma
leitura sem escrita de `elated-possum-295` mediu 71 NF-e de Produção
capturadas, com resumos e eventos. Só agregados saíram da leitura, e ela não
tem recibo versionado. A amostra é pequena: 1 a 8 itens por nota, média de
2,37. O tamanho é o JSON das linhas, como aproximação de `getDocumentSize`,
sem índices. A medição cobre só NF-e; a NFS-e não foi medida.

| Medida                         |    Média | Regressão por item      |
| ------------------------------ | -------: | ----------------------- |
| XML `procNFe`                  | 10.005 B | 7.659 B + 991 B/item    |
| XML `resNFe`                   |    541 B | Não se aplica           |
| XML `procEventoNFe`            |  4.951 B | Não se aplica           |
| Banco lógico por nota completa | 37.220 B | 27.391 B + 4.154 B/item |

O banco por nota é de 3 a 4 vezes o XML e é quase todo derivado dele: a
versão completa (cerca de 12,5 KB, em `result`), a versão de resumo mantida
depois do XML completo (cerca de 5,3 KB), a evidência fiscal (cerca de
3,6 KB, em `snapshot`) e os itens (cerca de 3,5 KB cada).

**Custo.** No modelo `paid-plans.mjs`,
em estresse, o backup de 12 horas custa R$ 8,30, R$ 16,61 e R$ 66,44 por mês
no Gratuito, no Intermediário e no Grande, contra R$ 0,40, R$ 0,75 e
R$ 2,70 de todo o armazenamento com a cota cheia. Um GB de banco custa
cerca de R$ 1,90 por mês de armazenamento e cerca de R$ 248 por mês no
backup, que o lê 60 vezes. Uma nota completa de 37 KB no banco custa cerca
de R$ 0,0092 por mês em backup.

**Limites.**

- O backup recusa o snapshot acima de 1 GiB do deployment inteiro, banco e
  arquivos (`maxSnapshotBytes`); a D04 fica sem RPO. Um Grande com os 2 GiB
  de arquivos cheios já não cabe.
- O [formato 2](../operacao/backup.md#backup-incremental-formato-2) limita
  cada tabela a 64 MiB (`TABLE_LIMIT`, em
  `scripts/lib/incremental-backup.mjs`). As duas versões de uma nota somam
  cerca de 17,8 KB em `documentVersions`, que chega a 64 MiB perto de 3.700
  notas no deployment; o limite então recusa o snapshot e limita a
  capacidade dos planos. Os bloqueios atuais do formato 2 (retenção e lock,
  coleta e ensaio) estão em
  [backup.md](../operacao/backup.md#gate-de-ativação-e-retenção-de-objetos).
- Com 37 a 48 KB por nota (48 KB corresponde a 5 itens pela regressão), o
  banco de 32 MiB do Gratuito comporta 700 a 900 notas no total; com 100 por
  mês, enche em 7 a 9 meses.

**Prazos.** A guarda fiscal segue o
[CTN, art. 173, I](https://www.planalto.gov.br/ccivil_03/leis/l5172compilado.htm),
e o art. 195, parágrafo único; a
[D01](../plataforma/RETENTION.md#guarda-após-o-encerramento-d01) conta até
31/12 do quinto ano seguinte ao fato, até cerca de 72 meses.

## Decisão

O dono do projeto decidiu, em 29/10/2026, o que segue. O que vem marcado
como decorrência não é texto do dono, mas segue dele sem escolha.

### 1. Backup

O backup continua a cada 12 horas, com RPO e RTO internos de 24 horas. Não
passa a uma execução por dia. A redução de custo vem de um banco quente
menor.

Decorrência: a economia de mover bytes do banco para arquivos depende do
formato 2. O formato 1 exporta com `--include-file-storage`, e nele mover
bytes do banco para arquivos não reduz o snapshot.

### 2. Compactação

Os dados derivados do XML original (por exemplo `result`, `fiscalEvidence` e
`snapshot`) deixam de ocupar o banco quente além do necessário para listagem
e busca. Mover, nunca descartar. A linha continua no banco com seus
metadados e hashes. O conteúdo vai para um blob imutável, conferido por hash
na leitura. Valores fiscais continuam texto decimal exato. A compressão do
blob é desenho da fase B.

### 3. Camadas

A nota fica na camada quente por 3 meses no Gratuito e 12 meses nos planos
pagos, e depois na camada fria até completar no mínimo cinco anos, pela
contagem da D01. A guarda segue [RETENTION.md](../plataforma/RETENTION.md),
inclusive a regra da organização mista: uma organização com qualquer dado de
Produção guarda também o Sandbox. O expurgo antecipado vale só para a
[organização sem Produção](../plataforma/RETENTION.md#organização-sem-produção-decidido-em-27102026).
A passagem nunca apaga originais, o expurgo segue a RETENTION, e nenhum ID é
recriado.

### 4. Comercial

1. Intermediário com 5 empresas, antes 3.
2. Plano anual com 2 meses grátis, a R$ 1.490 e R$ 4.990, por cartão no
   Stripe e Pix assistido. Nos dois planos, o anual só é ligado depois da
   fase E (#642).
3. No Gratuito, a captura em Produção admite no máximo 100 notas por mês,
   com a definição de nota da decisão 11; no Sandbox, a captura segue com
   cota de teste própria. A decisão 10 estende o limite à importação.
4. Os planos pagos não são convertidos para notas.
5. O catálogo continua desligado.

A unidade da cota do Gratuito está na decisão 10.

### 5. Reidratação

Este item ajusta a seção 5, itens 1 e 7, da ADR 0009. Ao reativar uma
organização arquivada, só a janela quente do plano volta ao banco; o
restante vai para a camada fria. A checagem de capacidade conta a janela
quente mais o resíduo de todas as notas, e não só a janela, como diz a
emenda. Quanto à ordem, a PR 6 da série da 0009 reidrata tudo, como antes, e
a regra da janela entra numa PR depois da fase C (fase C2). Isso substitui o
que a emenda da #643 atribuiu à PR 6.

Decorrência, como invariante: a reidratação sempre recria o resíduo quente
de toda nota (`fiscalDocuments`, o índice e as linhas que ficam no banco),
para preservar a listagem e a deduplicação.

Implementada na fase C2 ([#689](https://github.com/freecorps/freecorpsNFE-arquivo/issues/689));
veja [Fases](#fases).

### 6. Pacote da 0009 e camada fria no R2

O pacote da ADR 0009 de uma organização com notas frias referencia esses
objetos pelo hash, sem copiá-los. O lock do R2 segue o maior prazo entre o
do pacote e o da nota fria. Decorrência: a camada fria fica no R2, fora do
deployment. A partir da fase C, o pacote referencia por hash; antes dela não
há notas frias. Isso substitui a atribuição às PRs 4 e 6 da 0009.

### 7. Anual do Intermediário

O anual do Intermediário fica mantido. A fase E inclui, além do cenário de
100% de uso, um cenário com o uso medido em produção, no percentil 75 por
organização.

Cálculo desta ADR, como limite superior (backup zerado): no preço anual
(R$ 1.490 / 12 e R$ 4.990 / 12), a partir dos custos de `paid-plans.mjs` e
com 100% de uso, a margem base e em estresse é de 25,8% e 20,5% no
Intermediário e de 28,8% e 24,0% no Grande, contra as metas de 25% e 20%.

### 8. Original da nota fria no R2

O XML original de uma nota fria também vai para o R2, junto com os
derivados, e sai do teto de 1 GiB. O efeito em `documentArtifacts.storageId`,
`documentDownloads`, `fiscalGuard` e no pacote da 0009 fica para o desenho da
fase C.

### 9. Anual: reembolso e ciclo

Resolve a antiga pendência 4
([#642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642#issuecomment-6510521089)).

- Até 7 dias depois da compra, o reembolso é integral (arrependimento, CDC
  art. 49).
- Depois disso, os meses usados são recalculados pelo preço mensal cheio, e
  o cliente recebe a diferença; o acesso vai até o fim do mês civil corrente.
  - Exemplo: o Intermediário cancelado no 4º mês devolve
    R$ 1.490 − 4 × R$ 149 = R$ 894.
  - A partir do 10º mês, o reembolso é zero.
  - A punição é perder o desconto.
- Upgrade do Intermediário anual para o Grande anual: o cliente paga
  (R$ 4.990 − R$ 1.490) / 12 por mês restante, com o mês corrente contado
  inteiro. A renovação não muda, e a Freecorps complementa o aporte de
  R$ 172 antes de liberar.
- Downgrade só vale na renovação, sem reembolso.
- Mensal para anual: começa no dia 1 do mês seguinte ou imediatamente, com
  cobrança cheia, à escolha do cliente.
- Pix assistido segue as mesmas regras, com reembolso manual.
- A seção 5A dos termos precisa de revisão jurídica antes da oferta.
- Decidido pelo dono em 30/10/2026
  ([#642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642#issuecomment-6523073174)):
  - o reembolso integral em 7 dias vale para cada cobrança anual, inclusive
    as renovações, a confirmar na revisão jurídica;
  - "Não renovar" é pelo próprio cliente, sem reembolso e com os meses pagos
    mantidos; "Rescindir" passa pelo suporte, com o reembolso calculado pelo
    servidor e devolvido à mão pelo operador (Stripe ou Pix), e o acesso vai
    até o fim do mês civil corrente, ou termina na hora dentro dos 7 dias;
  - "a renovação não muda" quer dizer que o upgrade mantém a data de
    renovação, e a renovação passa a ser do Grande anual;
  - no cartão, o anual começa no dia 1 do mês seguinte; "imediatamente" é
    só pelo Pix.
- Decidido pelo dono em 31/10/2026:
  - o reembolso integral em 7 dias vale também para a cobrança de upgrade:
    desfeito nesse prazo, ela volta inteira, e o termo e a renovação voltam
    ao Intermediário;
  - depois dos 7 dias, a rescisão de um termo com upgrade devolve o total
    pago menos os meses usados, cada um pelo preço mensal cheio do tier em
    vigor nele. Exemplo: Intermediário anual de R$ 1.490, upgrade no 5º mês
    por R$ 2.333,33 e rescisão no 8º devolvem
    R$ 3.823,33 − (4 × R$ 149 + 4 × R$ 499) = R$ 1.231,33.

- Decidido pelo dono em 01/11/2026 (#428): a seção 5A dos termos de uso 1.0,
  publicados nesse dia, traz o anual como está acima, aprovada por ele sem
  revisão jurídica. Isso substitui a revisão jurídica pedida acima, inclusive
  a confirmação do arrependimento nas renovações e no upgrade
  ([decisões](../v1.0/TERMS-DRAFT.md#decisões-de-01112026)). O anual continua
  desligado até a #690.
- Decidido pelo dono em 03/11/2026: toda assinatura paga, mensal ou anual,
  corre por aniversário, do instante da contratação ao mesmo dia e horário do
  mês ou do ano seguinte; o anual no cartão começa e é cobrado na
  contratação; e as cotas dos planos pagos seguem o mês da assinatura. Isso
  substitui "no cartão, o anual começa no dia 1 do mês seguinte;
  'imediatamente' é só pelo Pix". O resto foi adotado no desenho da
  [ADR 0012](0012-periodo-por-aniversario.md), e não decidido pelo dono:
  - a escolha do Pix entre o dia 1 e o início imediato deixa de existir; o
    Pix começa na confirmação ou, na renovação pedida no último mês, no fim
    do plano em vigor;
  - "Mensal para anual: começa no dia 1 do mês seguinte ou imediatamente,
    com cobrança cheia, à escolha do cliente" passa a ser o anual no cartão
    cobrado e iniciado no pagamento, com cobrança cheia, sobre um mensal de
    tier igual ou menor, ou o anual Pix como renovação no fim do mensal; no
    cartão, um anual menor que o mensal em vigor espera o fim dele (regra de
    um plano pago por vez, aprovada pelo dono como desenho);
  - os meses do reembolso passam a ser os da assinatura, e o acesso depois
    da rescisão fora dos 7 dias vai até o fim do mês corrente da assinatura,
    no lugar de "o fim do mês civil corrente", nas duas vezes acima.

  Valores e prazos acima não mudam. A ADR 0012 ainda não está implementada.
  (Nota posterior: a ADR 0012 foi implementada nas fatias 0 a 2b, com o
  catálogo ainda desligado; ver o status dela.)

### 10. Importação e cota de notas do Gratuito

Resolve a antiga pendência 5
([#642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642#issuecomment-6510521089)).

- Em Produção, o limite é de 100 notas novas por mês, somando importação e
  captura. Ele substitui a cota de consultas de captura em Produção.
  Continuam valendo os limites técnicos: 120 consultas/h por empresa,
  cooldowns da SEFAZ e reserva de 18 MiB.
- No Sandbox, a cota de teste continua a de hoje (100 arquivos importados e
  100 consultas de captura por mês) e fica fora da conta de notas.

Implementada na fase D2, com a decisão 11: `notes` no catálogo do Gratuito,
contada pela unidade Documento de Produção e conferida na admissão
([USAGE.md](../plataforma/USAGE.md#cota-de-notas-do-essencial)).

Lote NFS-e ([#649](https://github.com/freecorps/freecorpsNFE-arquivo/issues/649)):
cada arquivo admitido reserva uma nota provisória, mas um lote NFS-e publica
até 20. O dono decidiu, em 30/10/2026, conferir a cota quando o lote é lido:
as notas novas do lote, somadas às publicadas e pendentes do mês sem a
provisória do arquivo, não podem passar do limite, ou o lote falha inteiro com
`NOTES_QUOTA_EXCEEDED`. Foram recusadas a reserva de 20 notas por arquivo, que
travaria o Gratuito com poucos arquivos pendentes, a recusa do lote NFS-e no
Gratuito e um teto de arquivos pendentes, que só reduziria o pior caso.

### 11. Definição de nota

Resolve a antiga pendência 6
([#642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642#issuecomment-6510521089)).

- Uma chave de acesso distinta conta 1 nota. Resumo, XML e eventos da mesma
  chave contam uma vez só.
- A mesma chave em duas empresas da organização conta 2 notas.

Implementada na fase D2: a nota é um `fiscalDocuments` de Produção, único por
organização, empresa, ambiente, modelo e chave, contado uma vez na primeira
publicação.

## Invariantes

Toda fase prova, na PR que a implementa:

- o histórico nunca é apagado;
- valores fiscais continuam decimais exatos;
- a leitura é conferida por hash e recusa se divergir;
- nenhum ID é recriado;
- a guarda mínima é cumprida;
- organizações, projetos e empresas ficam isolados;
- Sandbox e Produção ficam separados;
- a deduplicação por organização, empresa e ambiente vale também para a nota
  fria, na importação e na captura;
- repetição e retomada não duplicam efeito, e nenhum blob referenciado se
  perde;
- a passagem e um run da 0009 não correm ao mesmo tempo na mesma
  organização;
- a passagem não grava no R2 lock que impeça o expurgo antecipado da
  organização sem Produção, nem altera o que a detecção de `sandboxOnly` lê
  (ADR 0009, seção 1;
  [arquivo econômico](../operacao/arquivo-economico.md#elegibilidade-e-congelamento));
- os objetos frios no R2 são dependências do backup: entram no manifesto do
  formato 2 e são conferidos na publicação e na recuperação, como os pacotes
  da 0009 em `coldArchives`
  ([arquivo econômico](../operacao/arquivo-economico.md#backup-e-recuperação-da-plataforma));
- as notas frias entram na exportação da janela de 30 dias do encerramento
  (D01), nos downloads e nos exports;
- nenhum dado real entra em teste, recibo ou documento;
- o teto de 1 GiB e o limite de 64 MiB por tabela são conferidos antes de
  ligar a fase.

## Fases

| Fase | Assunto                                                                                                                               | Depende de                                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| A    | Esta ADR                                                                                                                              | Nada                                                                     |
| B    | Compactação do banco                                                                                                                  | PR 6 da série da ADR 0009                                                |
| C    | Camada fria no R2: índice, passagem, leitura e download frios, pacote da 0009 por hash, contrato REST, OpenAPI, SDK e console         | B; formato 2 ligado                                                      |
| C2   | Reidratação só da janela quente                                                                                                       | C                                                                        |
| D    | Catálogo e cobrança: 5 empresas; anual por Stripe e Pix; Gratuito com 100 notas por mês em Produção; termos (seções 5A e 9) e BILLING | Corre em paralelo a B e C                                                |
| E    | Modelo de custo com os cenários de 100% de uso e de uso P75                                                                           | B e C medidas; formato 2 ligado para medir a economia; liga o anual de D |

Cada fase abaixo diz o objetivo, o estado e onde está o procedimento. O
desenho de cada uma está no código e na PR que a entregou.

**B, compactação do banco.** Objetivo: tirar do banco quente os derivados do
XML (`result`, evidência fiscal, itens e `snapshot`) para um blob gzip
imutável por versão, conferido por hash na leitura (decisão 2 e pendências 1,
2, 10 e 11). Estado: entregue. As versões já gravadas migraram no hospedado e
na validação em 07/12/2026, e o código da migração saiu (#62). Restrições que
ficam:

- O gzip vem do `fflate`, com saída determinística, porque o runtime padrão
  do Convex não tem `CompressionStream` (`lib/documentContent.ts`). A
  identidade do blob é o SHA-256 do conteúdo sem compressão.
- Uma query não lê arquivos, então cada leitor confere o acesso numa query,
  lê o blob numa action Node e só responde se a query seguinte devolver o
  mesmo plano. Os leitores rodam em Node porque o critério do dono pede ler
  3× o limite do blob, e o V8 não alcançou na prova de margem de 01/11/2026.
- Uma versão com blob é sempre lida dele; blob ausente ou divergente
  responde `UNAVAILABLE` e nunca cai para a cópia em linha.
- Toda versão nova grava o blob, relê-o e retira a cópia em linha. A que não
  consegue (conteúdo acima do limite, itens fora de posição ou organização em
  custódia) guarda a cópia em linha para sempre e é lida dela.
- Para o escritor que morre entre o vínculo e a verificação, os mantenedores
  escolheram uma consulta de detecção só de leitura
  (`importProcessing.unverifiedContent`) em vez de um reconciliador: o
  operador repara cada versão rodando `storeContent` para ela
  ([camada-fria.md](../operacao/camada-fria.md)). Sem a auditoria da
  migração, nada mais tira `contentVerifiedAt` de um blob que deixe de ler.

**C, camada fria no R2.** Objetivo: depois da janela quente do plano, o
conteúdo e o XML original da nota vão para um bucket R2 próprio (decisões 3,
6 e 8), e a linha, a listagem, o cartão e a chave de deduplicação ficam no
banco. Estado: entregue atrás de `FNFE_COLD_TIER=enabled`
([#689](https://github.com/freecorps/freecorpsNFE-arquivo/issues/689),
[#740](https://github.com/freecorps/freecorpsNFE-arquivo/pull/740)). O
procedimento está em [camada-fria.md](../operacao/camada-fria.md). Escolhas
do desenho que o código não explica:

- Não há cifra na aplicação: o R2 cifra em repouso, e toda leitura confere o
  SHA-256 pelo codec da fase B. Todo leitor do original passa por
  `lib/documentOriginalRead.ts` e responde `UNAVAILABLE` sem cair para outra
  cópia.
- Não há cron, porque o smoke da publicação exige zero crons: o operador
  inicia o job uma vez, e cada varredura agenda a seguinte.
- Passagem e run da ADR 0009 nunca correm juntos na mesma organização
  (`ARCHIVE_COLD_TIER_MOVING`).
- A REST e o SDK não indicam a camada: o contrato v1 está publicado e não
  aceita campo novo num schema existente sem versão major. Só o console
  mostra a camada na listagem.
- Lock do bucket frio, decidido pelo dono em 02/11/2026: o R2 só trava por
  prefixo, então a chave da nota de Produção leva o ano em que termina a sua
  guarda, com uma regra por ano, e o Sandbox fica sem lock. A passagem só
  move a nota cujo ano tem regra confirmada, e o pacote da 0009 estende o
  lock até o seu `retainUntil`, o maior prazo da decisão 6
  ([camada-fria.md](../operacao/camada-fria.md#lock)).
- Só vai ao frio o original que é da nota; lote NFS-e e original
  compartilhado ficam quentes e não seguram a nota (`coldTier.noteOriginals`).
- A coleta de órfãos usa uma intenção gravada antes de cada objeto
  ([camada-fria.md](../operacao/camada-fria.md#objetos-órfãos)).
- O pacote da 0009 e o backup referenciam os objetos frios pelo hash, sem
  copiá-los ([backup.md](../operacao/backup.md#documentos-frios-da-adr-0010)).

**C2, reidratação só da janela quente.** Objetivo: a decisão 5. Estado:
implementada
([#689](https://github.com/freecorps/freecorpsNFE-arquivo/issues/689)), mas,
desde a [ADR 0014](0014-guarda-so-com-a-conta-ativa.md), nenhuma organização
aberta é arquivada, então nenhum caminho novo a alcança. Por decisão do dono,
o executor da ADR 0009 não grava no bucket frio nem recebe credencial nova:
os arquivos das notas fora da janela sobem ao Convex em lotes e passam pela
mesma passagem da fase C. A regra da janela é uma só para a varredura e a
reidratação (`coldTier.hotWindowCutoff`). A nota que deixa de poder passar
durante a etapa volta inteira ao quente; com retenção legal ativa no começo,
tudo volta quente (pendência 6). Nada é apagado, e nenhuma guarda fica mais
curta. O procedimento está em
[arquivo-economico.md](../operacao/arquivo-economico.md#reidratação-com-ids-novos)
e em [camada-fria.md](../operacao/camada-fria.md#na-reidratação).

**D, catálogo e cobrança.** Estão implementadas as 5 empresas do
Intermediário (decisão 4, item 1) e, na fase D2, a cota de notas (decisões 10
e 11), que a [emenda da #708](#emenda-de-11122026-708) passou ao Essencial. O
anual segue a decisão 9, a [ADR 0012](0012-periodo-por-aniversario.md) e as
emendas abaixo.

**E, modelo de custo.** Sem entrega registrada nesta ADR.

O desenho técnico de cada fase é decidido na PR da própria fase e revisado
com o código, sem nova decisão do dono, salvo se tocar um invariante ou uma
pendência. Isso inclui o formato e o nome do blob e do objeto no R2, a
compressão, a intenção de upload e o hash, o gzip determinístico, a coleta
de órfãos, o gatilho e o job da passagem, a identidade age e a rotação de
destinatários e as credenciais do R2.

## Pendências do dono

Decididas pelo dono em 30/10/2026 ([#642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642#issuecomment-6527244446)):

- **1. Versão de resumo depois do XML completo:** compactada, nunca descartada.
- **2. Alcance da camada quente:** no banco ficam só metadados e um cartão
  pequeno, para listagem e deduplicação; o conteúdo da versão, a evidência fiscal e os itens vão para um
  blob gzip por versão.
- **10. Em qual cota os blobs contam:** na de arquivos, pelo tamanho
  comprimido; o backfill nunca é recusado por cota.
- **11. NFS-e nas camadas:** NF-e e NFS-e são compactadas juntas na fase B,
  com a NFS-e medida sinteticamente; a camada fria da NFS-e espera a fase C.

Decididas pelo dono em 02/11/2026
([#689](https://github.com/freecorps/freecorpsNFE-arquivo/issues/689)):

- **3. Data da idade quente para fria:** a primeira entrada na plataforma
  (`fiscalDocuments.createdAt`), e não a emissão. Uma nota antiga recém-importada
  fica quente pela janela inteira.
- **5. Nota fria na listagem:** aparece na listagem padrão do console e da
  REST, sem filtro. O resíduo quente mantém a listagem como está.
- **6. Retenção legal durante a passagem:** uma retenção legal ativa impede a
  passagem, como diz o arquivo econômico. As notas ficam quentes até a
  liberação.
- **7. Depois de cinco anos, numa organização ativa:** a nota continua fria. O
  expurgo segue só a RETENTION, sem fluxo novo.
- **8. Mudança de plano e organização sem plano:** vale o plano em vigor na
  varredura, 3 meses no Gratuito e 12 em qualquer outro, inclusive
  personalizado e sem plano. No downgrade, o que passou de 3 meses vai ao
  frio; no upgrade, a nota fria não volta.

As demais não estão decididas.

- **4. Tamanho do Gratuito:** o resíduo por nota fria é estimado em 4 a 7 KB,
  a medir na fase B. No horizonte da D01, cerca de 72 meses, 100 notas por
  mês dão 7.200 notas. Com 4 KB, o resíduo soma cerca de 27,5 MiB; mais as
  300 quentes (37 a 48 KB), cerca de 38 a 41 MiB. Com 7 KB, o resíduo soma
  cerca de 48 MiB; mais as quentes, cerca de 59 a 62 MiB. Em todos os casos
  passa dos 32 MiB.
- **9. Aporte de custódia** (R$ 60, R$ 108 e R$ 280) e a fórmula do pacote
  frio. Resolvida em 09/12/2026 pela
  [ADR 0014](0014-guarda-so-com-a-conta-ativa.md): sai o aporte, e a guarda
  vale só enquanto a organização está ativa.

## Alternativas recusadas pelo dono

- Backup uma vez por dia.
- Converter as cotas dos planos pagos para notas.
- Limitar a guarda a um mês; o dono considerou e escolheu as camadas
  ([#642](https://github.com/freecorps/freecorpsNFE-arquivo/issues/642)).

## Emenda de 11/12/2026 (#708)

Decidida pelo dono do projeto em 11/12/2026. O texto acima fica como foi
decidido; esta emenda diz o que mudou nos planos, e o que ela não cita
continua valendo.

- **O "Gratuito" das decisões 4, 10 e 11 e do restante desta ADR passa a ser o
  Sandbox** (chave interna `free`): R$ 0, sem vencimento, só Sandbox, com
  `notes: 0`. Nenhuma entrada nova em Produção (importação, captura ou emissão
  NFS-e) é admitida; a recusa é `PLAN_REQUIRED`. As cotas e a capacidade do
  Sandbox são as do antigo Gratuito, o subsídio de R$ 17,00 continua e a
  guarda quente dele continua de 3 meses (decisão 3).
- **A cota de 100 notas novas por mês em Produção (decisão 10) passa para o
  Essencial**, plano novo (chave `essential`) de R$ 50,00 por mês no cartão,
  com as demais cotas e a capacidade do antigo Gratuito, sem subsídio e com a
  guarda quente de 12 meses dos planos pagos. A soma de importação e captura, a
  unidade Documento e a definição de nota (decisão 11) não mudam.
- **O preço anual do Essencial, R$ 500 (12 meses pelo preço de 10, decisão 9),
  está decidido e não está à venda.** Entra numa PR seguinte, com o desenho do
  upgrade do anual do Essencial.
- Plano gravado antes da mudança mantém os limites gravados na linha
  (`usagePlans`). O custo do Essencial a R$ 50 está em
  [PLATFORM-COSTS.md](../plataforma/PLATFORM-COSTS.md#resultado-condicional-com-um-bucket).

## Emenda de 11/12/2026 (#720)

Pedida pelo dono do projeto na #720. A emenda anterior deixou o anual do
Essencial decidido e fora de venda; esta o põe à venda e amplia o upgrade da
decisão 9, que o texto acima descreve só do Intermediário para o Grande.

- **O Essencial anual é vendido a R$ 500** (12 meses pelo preço de 10), pelo
  preço anual `fnfe_plan_essential_annual_brl`. Sem esse preço no Stripe, o
  anual do Essencial é recusado antes da cobrança.
- **O upgrade do anual vai a qualquer tier acima do que o termo tem no mês**:
  do Essencial ao Intermediário ou ao Grande, e do Intermediário ao Grande. O
  preço é a regra da decisão 9 com o preço anual do tier de partida:
  (anual do destino − anual do tier do mês) / 12 por mês restante, com o
  corrente inteiro.
- **Um termo pode subir mais de uma vez.** Cada upgrade é uma cobrança
  própria, com os 7 dias de arrependimento dela; "Desfazer upgrade" volta o
  último, e uma rescisão fora dos 7 dias da cobrança anual devolve inteiros
  os upgrades ainda nos 7 dias, do último ao primeiro. Os meses usados
  continuam pesados pelo preço mensal cheio do tier de cada mês.
