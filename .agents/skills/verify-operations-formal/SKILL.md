---
name: verify-operations-formal
description: "Verificar com TLC o modelo TLA+ do ciclo da operação (lease, timeout de transporte, reconciliação, varredura, pausa e retomada) e mantê-lo em dia com o código. Use quando operationModel.test.ts falhar ou ao mudar o protocolo de operações ou um executor que envia efeito externo."
---

# Verificar o ciclo da operação

O modelo [`model/OperationLifecycle.tla`](model/OperationLifecycle.tla)
descreve uma operação persistida
([OPERATIONS.md](../../../docs/plataforma/OPERATIONS.md)) com dois workers,
lease, timeout de transporte, reconciliação, recuperação pela varredura,
pausa e retomada. O TLC percorre todas as ordens desses passos dentro dos
limites abaixo. Os testes de exemplo cobrem as ordens que alguém escreveu;
este modelo cobre as que ninguém escreveu, dentro dos limites.

## Quando usar

- `platform/convex/operationModel.test.ts` falhou: uma função coberta mudou
  desde a última revisão contra o modelo (lista em
  [`covered.json`](covered.json)).
- A mudança toca o estado da operação (`state`, `stage`, `generation`,
  `fence`, lease, `uncertain`, orçamento) ou um executor ou reconciliador que
  envia efeito externo.

## Rodar

Da raiz do repositório, com Java 11+ no PATH:

```bash
node .agents/skills/verify-operations-formal/scripts/check.mjs
```

O script baixa o `tla2tools.jar` 1.7.4 (TLC 2.19) do release oficial para a
pasta temporária do sistema, confere o SHA-256
`936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88` e só então
executa. `--jar <caminho>` usa um jar já baixado (o checksum é conferido do
mesmo jeito), `--only main,deep` roda parte e `--json` devolve o resultado
estruturado. Cada configuração roda numa pasta temporária nova, com cópia do
modelo; a saída completa do TLC fica lá (`tlc.out`). Sai com 0 quando todas
as configurações têm o desfecho esperado, 1 quando alguma diverge e 2 em erro
de execução (Java ausente, checksum divergente). Leva cerca de 30 segundos.

| Configuração | Desfecho esperado |
| --- | --- |
| `main` | Sem erro: protocolo genérico, fonte sem deduplicação |
| `deep` | Sem erro: `main` com 4 tentativas |
| `no-reconciler` | Sem erro: tarefa sem reconciliador |
| `issuance` | Sem erro: adaptador da emissão NFS-e, fisco deduplica pelo Id da DPS |
| `broken-no-reconciliation-effect` | Viola `AtMostOneEffect` |
| `broken-no-reconciliation-execute` | Viola `NoExecuteWhileOwed` |
| `broken-resend-without-dedup` | Viola `AtMostOneEffect` |
| `broken-resend-without-consult` | Viola `NoResendWithoutConsult` |
| `broken-abandon-after-effect` | Viola `AtMostOneEffect` |
| `reach-success-by-reconciliation` | Viola `NoSuccessByReconciliation` (testemunha de alcance) |
| `reach-manual-reconciliation` | Viola `NoManualReconciliation` (testemunha de alcance) |

As quebras provam que o modelo detecta a falha; as testemunhas provam que o
modelo alcança o sucesso pela reconciliação e a reconciliação manual além do
limite, sem o que um verde seria vazio. O TLC para na primeira violação, por
isso cada regra quebrada tem a sua configuração.

## O que o modelo garante

Dentro dos limites e das hipóteses:

- **`AtMostOneEffect`**: a fonte aplica no máximo um efeito por operação.
- **`NoBlindExecute`** (protocolo genérico): o executor nunca envia enquanto
  uma requisição anterior ainda pode chegar ou o efeito já existe.
- **`NoExecuteWhileOwed`**: depois que uma tentativa saiu de `calling` sem
  resposta que a resolva (timeout, queda do worker, lease vencida, pausa),
  nenhum claim roda o executor; só a reconciliação. A obrigação é registrada
  num histórico próprio do modelo, independente do `uncertain` do código, e a
  ausência observada pelo reconciliador não a encerra. Um `transient`
  registrado não cria a obrigação: no genérico ele prova a ausência; na
  emissão (429, 5xx), que não prova, o executor volta e a proteção é
  `NoResendWithoutConsult`.
- **`NoResendWithoutConsult`** (emissão): com uma submissão já registrada, a
  tentativa só marca e envia de novo depois de a consulta da DPS, na mesma
  tentativa, responder "não encontrada".
- **`SucceededHasEffect`**: `succeeded` só com o efeito aplicado na fonte.
- **`TerminalIsFinal`**: `succeeded` e `failed` não mudam mais.

Na emissão NFS-e, o executor e o reconciliador são a mesma função
(`runIssue`): com submissão registrada, consultam a DPS e só reenviam depois
de "não encontrada". Uma requisição antiga ainda em voo pode chegar depois
dessa consulta. `broken-resend-without-dedup` mostra que, sem a deduplicação
do fisco pelo Id da DPS, isso daria duas notas: a garantia da emissão depende
dessa hipótese externa, que o modelo não prova. A Sefin de produção tem dois
endereços, e nada prova que um deduplique o que entrou pelo outro; por isso o
endereço fica congelado no snapshot, e envio, consulta e reenvio de uma nota
são sempre à mesma fonte, a única do modelo. Como a deduplicação sozinha
manteria `AtMostOneEffect` verde, `broken-resend-without-consult` pula a
consulta mantendo a deduplicação e confere a regra da consulta em si.

## Limites e hipóteses

- **Limites**: 2 workers, 1 operação, `MaxAttempts = 2` (4 em `deep`) e 3
  recuperações (`MaxRecoveries`; o código usa 6 tentativas e 12
  recuperações). Falhas não têm limite
  próprio: timeout, queda do worker, lease vencida, pausa e chegada tardia
  podem ocorrer em qualquer passo, e o orçamento de recuperações limita a
  exploração. Operações não compartilham estado do protocolo, só pool e
  lease de uso, que não afetam as propriedades; por isso basta uma.
- **Atomicidade**: cada mutation (`claim`, `beginEffect`, `recordOutcome`,
  `checkpoint`, `publish`, `recover`, `markSubmitted`, `markEffectSent`,
  `controlOperation`) é um passo. A action do worker não é: escolher o
  caminho, enviar, a fonte aplicar e o adaptador responder são passos
  separados.
- **Sobreaproximações**: qualquer worker ocioso pode reivindicar uma operação
  reivindicável a qualquer momento (cobre job duplicado, atrasado ou perdido,
  `dispatch` e `nextAttemptAt`); a recuperação roda a qualquer momento em
  estado de espera (cobre job do pool terminado ou ausente); uma requisição
  pode chegar à fonte a qualquer momento, inclusive depois de outra geração;
  qualquer pausa (pessoa, acesso, certificado, gate) pode ocorrer em qualquer
  estado não terminal e não pausado; a retomada pode ocorrer sempre que o
  protocolo a aceita, e o código ainda a recusa por acesso revogado ou por
  empresa arquivada com a operação em `ready` sem incerteza, fora da carga
  `import` (#1040). A recusa
  não grava nada: só tira caminhos dos que o modelo já percorre. Pelo mesmo
  motivo, a emissão com a resposta guardada, que não pausa mais pelo A1
  (#1066), não muda `RecordOutcome`.
- **Contrato dos adaptadores**: no protocolo genérico, `transient` só quando
  o adaptador prova que a requisição não chegou (o modelo a descarta). A
  emissão classifica 429, 5xx, 401 e 403 como `transient`
  (`packages/fiscal-nfse/src/nacional.ts`), o que não prova ausência: ali a
  requisição continua podendo chegar, e a segurança vem da consulta antes do
  reenvio e da deduplicação do fisco. Em `Act`, a consulta só dá `absent` sem
  efeito na fonte: quais corpos de 404 provam isso é critério de
  `fiscalAbsence` (#1401), hipótese do modelo e não resultado dele. `definitive` é recusa da fonte, sem
  efeito; `success` só com o efeito aplicado; `uncertain` em qualquer caso.
  `abandonBeforeEffect` só é chamado antes do envio (na emissão, por
  `pauseRevoked`, incerto quando já houve submissão); a recusa por `effectAt`
  é a defesa quando o domínio erra depois de `certificateUse.complete`.
- **Ciência da Operação** (`nfe.manifest`, #590): fora do modelo. Ela não fica
  em `paused` nem incerta depois de parar (`pauseOperation` a encerra por
  `endManifestOperation`), e a incerteza mora nos envios da nota, que
  sobrevivem à operação. A unicidade do efeito vem dos mesmos bytes assinados e
  da deduplicação do fisco pelo `Id` do evento (`573`), provadas por
  `manifestationSends.test.ts`. Nos ramos dela em `claim`, `pauseOperation` e
  `certificateUse.complete` nada muda para as outras tarefas, que o modelo
  continua descrevendo.
- **Nota capturada antes da emissão** (#1346): entre `RecordOutcome` e
  `Checkpoint`, `operationWorker.run` chama a leitura que a tarefa declara em
  `checkpointReaders`, que abre os originais do documento criado pela captura.
  Ela não chama o fisco nem muda o protocolo; se falha, é `Crash`, e se recusa,
  segue o `Checkpoint` de sempre.
- **Espera por outra operação** (#1358): `waitOperation` sem horário para a
  operação em `paused` antes de qualquer envio, sem criar incerteza, e a volta
  dela não gasta recuperação. Só o evento de CT-e capturado, que não tem efeito
  externo, a usa. Como toda espera, fica fora do modelo. O agendamento de
  `importProcessing.resumeEvents` no fim de `retryOperation` não escreve na
  operação retomada e não muda `RetryOp`. A pausa de uma pessoa sobre essa
  operação já parada (`controlOperation`) só troca o código e a geração.
- **Fora do modelo**: o desfecho `wait` (`waitOperation`, nada enviado, não
  gasta orçamento; excluído para a exploração terminar), `markSubmitted`
  bloqueado (vira `uncertain` sem envio), `onSucceeded`, checkpoint do
  domínio, recibos, uso, alertas e escritas de domínio. Autorização fiscal e
  comportamento de produção não são provados por modelo.

## Ações e funções

| Ação do modelo | Função no código |
| --- | --- |
| `Claim` | `operations.claim`, `operations.dispatch`, `schedule` e o início de `operationWorker.run` |
| `BeginEffect` | `operations.beginEffect` |
| `Act`, `Send`, `Respond` | a action do executor ou do reconciliador chamada por `operationWorker.run`; na emissão, `issuanceWorker.runIssue` e `reconcileIssue`, com `issuanceProcessing.prepareIssue` (submissões) e `consultByDps`/`fiscalAbsence` de `packages/fiscal-nfse` (consulta) |
| `MarkSubmitted` | `issuanceProcessing.markSubmitted` |
| `MarkEffect` | `markEffectSent`, chamado por `certificateUse.complete` |
| `Land` | a fonte externa aplicando a requisição |
| `RecordOutcome` | `operations.recordOutcome` (com `retryOperation`) |
| `Abandon` | `abandonBeforeEffect`; na emissão, por `issuanceProcessing.pauseRevoked` |
| `Checkpoint`, `Publish` | `operations.checkpoint`, `operations.publish`; na emissão cuja nota a captura já recebeu (#1346), `issuanceProcessing.adoptCaptured`, que chama `operations.checkpoint` na própria transação |
| `Crash` | a action do worker que lança ou some |
| `LeaseExpire` | o relógio passando de `leaseUntil` |
| `Recover` | `recover`, por `recoverOne`, `recoverBatch` (varredura) e `onComplete` |
| `Pause`, `Resume` | `controlOperation` (pausa e retomada, inclusive a reconciliação manual além do limite) e as pausas por acesso, certificado ou gate (`pauseOperation`) |
| `CanResume`, `Exhausted` | `resumeDenial`, com `spentCode` e `attemptsExhausted`: a recusa que `controlOperation` aplica e o Painel consulta (#1519); o acesso e a empresa arquivada ficam fora do modelo, como dito acima |
| `RetryOp`, `PauseOp` | `retryOperation`, `pauseOperation` |
| `Active` | `activeClaim` |

`covered.json` guarda o SHA-256 do texto de cada uma dessas funções (com
espaços colapsados) na revisão `reviewedCommit`, conferida contra o modelo.

## Correspondência com o código

`broken-no-reconciliation-*` corresponde a tirar `|| op.stage === "calling"`
de `recover` em `platform/convex/operations.ts`, e só dali: a pausa continua
marcando `calling` como incerto. Na revisão `039fe6bf`, essa
mesma quebra no código, feita numa cópia descartável, reprovou 2 testes de
`operations.test.ts` ("retoma após falha na etapa calling sem duplicar
documento/resultado/uso" e "falha transitória e ausência na reconciliação
nunca liberam nova execução") e 6 sementes de
`operationInterleaving.test.ts`. Os contraexemplos do TLC seguem essa ordem:
claim, `beginEffect`, o worker cai ou a lease vence durante o envio, a
recuperação volta a `retry_wait` sem incerteza e outro worker reivindica como
executor; em `-effect`, a requisição antiga chega e o reenvio também.

`broken-resend-without-consult` corresponde a tirar a consulta por Id da DPS
de `runIssue` quando `submissions > 0`.

`broken-abandon-after-effect` corresponde à recusa de `abandonBeforeEffect`
depois de `effectAt`, provada no código por `certificates.test.ts`.

## Ler o resultado

- **Configuração principal com violação**: leia o trace em `tlc.out`. Se
  cada passo pode acontecer no código (confira a função da tabela), é
  candidato a defeito do produto: reproduza com um teste em
  `operationInterleaving.test.ts` ou `operations.test.ts` antes de afirmar.
  Se um passo não pode acontecer, é erro de modelagem: corrija a ação, nunca
  a propriedade.
- **Quebra ou testemunha sem violação**: o modelo deixou de detectar a falha
  ou de alcançar o caso; é erro de modelagem.
- **`failed:exit-*` ou `deadlock`**: erro de sintaxe, estado sem saída ou
  execução interrompida; não é aprovação nem contraexemplo.

## Depois de mudar o código

1. Leia a mudança de cada função que `operationModel.test.ts` apontou e as
   funções novas que escrevem o mesmo estado ou enviam efeito externo.
2. Atualize a ação correspondente do modelo, ou registre aqui por que a
   mudança não a altera. Uma garantia nova ou retirada muda também
   `OPERATIONS.md`.
3. Rode o check. Todas as configurações precisam do desfecho esperado.
4. Grave em `covered.json` o hash que o teste imprimiu e o novo
   `reviewedCommit`. Nunca atualize o hash sem os passos 1 a 3: um modelo
   antigo continuar verde não prova que ainda descreve o código.
5. Se o diagrama de estados mudou, atualize o de
   [OPERATIONS.md](../../../docs/plataforma/OPERATIONS.md#estados-e-posse-da-execução).
