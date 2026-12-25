# Expurgo dos encerrados sob D01

Este runbook apaga os documentos fiscais das organizações encerradas antes de
08/01/2027, que ainda estão sob a guarda D01
([ADR 0014, §5](../adr/0014-guarda-so-com-a-conta-ativa.md#5-a-regra-vale-também-para-quem-já-encerrou);
#499). O efeito é irreversível na produção. A regra e o que fica estão em
[RETENTION.md](../plataforma/RETENTION.md#expurgo-dos-encerrados-sob-d01).

## Antes de rodar

- **Data.** Os termos de uso 1.5 e a política de privacidade 1.2 valem para
  todas as organizações a partir de 08/01/2027, meia-noite de Brasília. Antes
  disso, a função recusa com `LEGACY_UNGUARD_NOT_IN_EFFECT`.
- **O "vai" do mantenedor.** Ele fica registrado num comentário da
  [#499](https://github.com/freecorps/freecorpsNFE/issues/499), com a data.
  Sem esse comentário, não rode. O link do comentário é o `reason` abaixo.
- **Backup.** Rode o [backup](backup.md) da produção e confira o recibo antes
  do expurgo.
- **Alvo.** Confira o deployment de cada comando, como em
  [deploy-producao.md](deploy-producao.md).

## 1. Conte o que vai sair

```sh
bunx convex run legacyClosures:summary '{"paginationOpts":{"numItems":100,"cursor":null}}' --deployment <deployment>
```

A resposta traz só contagens e prazos, sem organização. Repita com o
`continueCursor` até `isDone: true` e some as páginas:

| Campo         | O que conta                                                              |
| ------------- | ------------------------------------------------------------------------ |
| `pending`     | Encerramentos sob D01 que o expurgo marca, por estado                    |
| `held`        | Dos pendentes, os que têm retenção legal ativa: nada sai até a liberação |
| `unguarded`   | Encerramentos que já estão sem guarda                                    |
| `expired`     | Encerramentos com a guarda já vencida: nada a fazer                      |
| `archived`    | Encerramentos com run de arquivo frio: ficam de fora                     |
| `exportUntil` | Primeiro e último fim de janela dos pendentes ainda em `closing`         |
| `guardUntil`  | Primeiro e último fim nominal da guarda que o expurgo encurta            |

Anote os totais no comentário da #499.

## 2. Rode

```sh
bunx convex run legacyClosures:unguard '{"actor":"<login GitHub>","reason":"<link do vai na #499>","cursor":null}' --deployment <deployment>
```

A primeira página responde na hora. As seguintes continuam sozinhas pelo
scheduler, com o mesmo `actor` e `reason`. Cada página registra
`organization.legacy-unguard-page` no log, e cada encerramento marcado,
`organization.closure-unguarded`, só com ids e datas.

Para cada encerramento já expurgado, a verificação da guarda roda na hora e
apaga a classe `fiscal` em lotes de 200, com `organization.unguarded-purged`
no log a cada lote. Quem ainda está na janela de exportação a mantém inteira,
e a classe `fiscal` sai logo depois do expurgo dele.

## 3. Confira

Rode o `summary` de novo até `isDone`. Ao fim, `pending` fica zerado e
`unguarded` cresce o que `pending` tinha. Repetir o `unguard` não marca nada
de novo.

Depois, copie `organizationClosure:decisions` para o registro restrito de
D02, como a cada encerramento
([Retenção](../plataforma/RETENTION.md#encerramento-implementado-d01)): um
restore reaplica `withoutGuard` com cada decisão.

## Fora do expurgo

- **Arquivo frio (`archived`).** O pacote no R2 guarda as notas fora do banco.
  Apagar as linhas quentes não o remove. Leve os casos ao mantenedor; a
  decisão segue o [arquivo econômico](arquivo-economico.md).
- **Pagamento retido.** A cobrança é da classe `commercial` e fica
  até o fim da guarda dela. O que ainda
  espera uma pessoa aparece em `operatorSummary:heldPayments`, mesmo depois do
  expurgo ([como resolver](../plataforma/BILLING.md#pagamento-retido-e-encerramento)).
- **Retenção legal (`held`).** O encerramento fica marcado, e os documentos
  saem na verificação seguinte à liberação da retenção.

## Se der errado

Um erro num lote desfaz só aquele lote; a agenda da guarda continua e tenta
de novo (`organization.unguarded-purge-failed` no log). Não há volta para o
que já saiu: só o backup tirado antes tem os documentos, e um restore dele
reaplica as decisões do registro, inclusive `withoutGuard`.
