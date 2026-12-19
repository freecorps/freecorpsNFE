# Arquitetura da importação de NF-e: mantida (#927)

A importação continua com `processNfe` em TypeScript numa action Node do Convex. Nenhuma
candidata chegou a esta etapa: a [#925](../925/README.md) dispensou a otimização em TypeScript
e a [#926](../926/README.md), a etapa em WebAssembly, as duas porque nem o custo zero alcança o
ganho mínimo fixado na [#924](../924/README.md#critérios). O protótipo em Rust do #922 já estava
descartado, porque muda o resultado fiscal. Não havia, portanto, candidata em que simular
falhas. O que segue confere as garantias na arquitetura mantida, com os testes que já existiam e
dois novos.

Dentro da operação de cada arquivo, o custo dominante são as transações do Convex
([custo residual](../925/README.md#custo-residual)); no lote de 20, o envio sequencial dos
arquivos ocupa quase todo o tempo ([#924](../924/README.md#resultado)). Reduzir as transações é outro trabalho, fora do mapa
#922, e não passa por trocar o motor fiscal.

## Cenários e testes

Em 18/12/2026, sobre `cfc33cf0` mais os dois testes novos, todos os citados aqui e na tabela
seguinte passaram sem cache, numa rodada de 19 arquivos e 241 testes. `bun run xml:oracle` deu 81 casos iguais. Com `--candidate
mutant:xsd-event-detail` e `--candidate mutant:decimal-scale`, acusou 24 e 28 divergências. Salvo indicação, os arquivos ficam em `platform/convex/`.

| Cenário                   | Teste                                                                                                                                                                                                                                                      | O que prova                                                                                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Falha após gravação       | `imports.test.ts` › "retomada dos lotes preserva a saída completa; produtos alterados: %s"                                                                                                                                                                 | Com 25 de 60 itens gravados e a lease vencida, a retomada completa a mesma versão. Se a saída mudou, termina em `PROCESSING_CHANGED` sem publicar |
| Falha após gravação       | `operations.test.ts` › "retoma após falha na etapa %s sem duplicar documento/resultado/uso"                                                                                                                                                                | As quatro etapas da operação, com tarefa sintética                                                                                                |
| Retomada concorrente      | `imports.test.ts` › "idempotências distintas e workers concorrentes convergem para uma nota lógica"; `operations.test.ts` › "dois claims e agendamento duplicado têm um único vencedor"                                                                    | Uma nota e um vencedor. O teste de retomada acima recusa também a gravação do worker antigo                                                       |
| Duplicata                 | `imports.test.ts` › "mesma intenção retoma após perda da resposta; confirmação repetida não duplica" e "outro artefato da mesma chave conserva hash e resultado sem sobrescrever o publicado"                                                              | Mesmo pedido devolve a mesma operação; bytes diferentes da mesma chave viram `ARTIFACT_CONFLICT`                                                  |
| Recusa                    | `imports.test.ts` › "empresa incompatível preserva original, mas não publica nem expõe dados normalizados"; `refusalReprocess.test.ts` › "reprocesses technical refusals of an older parser into the NF-e history, once (#499)"                            | A recusa não publica, e reprocessá-la com parser novo a mantém no histórico                                                                       |
| Reprojeção                | `documents.test.ts` › "reindexes existing publications and rebuilds from original bytes without rewriting their versions"; `documentsEvents.test.ts` › "conflicting claims remain explicit and a stale reconstruction cannot overwrite a newer generation" | A situação volta dos originais sem mudar o resultado gravado nem seu hash, e uma geração antiga não vence a nova                                  |
| Reprojeção, original ruim | **Novo:** `documents.test.ts` › "a rebuild from a %s original keeps the last situation and the history (#927)"                                                                                                                                             | Original ausente ou com hash diferente leva a `unavailable`, sem tocar situação, versões, evidência ou eventos                                    |

| Garantia              | Teste                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Histórico             | `imports.test.ts` › "duas versões reais do processador preservam original e resultado anterior"; `documents.test.ts` › "reprocesses through HTTP 202 using one operation and keeps old versions and exact items"                                                                                                                                                                   |
| Fingerprint           | `packages/fiscal-nfe/purpose.test.ts` › "reprocessing %s keeps the fingerprint recorded before the purpose existed"; `documents.test.ts` › "deduplicates fiscal interpretations independently of history and preserves disagreements"; `documentsLayout.test.ts` › "keeps a conflict when the PL_010f-era evidence differs beyond the XSD step" (divergência fiscal vira conflito) |
| Versão do parser      | O teste de recusa acima, de `refusalReprocess.test.ts`, confere `nfe-parser/N` em cada versão                                                                                                                                                                                                                                                                                      |
| Conteúdo persistido   | `lib/documentContentCleanup.test.ts` › "two runs of the writer on the same version converge on one blob and one verification" e "a blob that reads back different from its reference never clears the copy"; `lib/documentContentRead.test.ts` › "rebuilds the fiscal projection from the blob, not from the inline copy"                                                          |
| Isolamento            | `imports.test.ts` › "mesmo hash em outra organização não revela existência nem concede acesso"; `restIsolation.test.ts` › "keeps every REST route of an API key inside its project's company grants"; `documents.test.ts` › "rejects foreign documents, versions and artifacts without revealing their existence"                                                                  |
| Webhook da importação | `webhooks.test.ts` › "publishes document and import events from real XML processing without duplicate logical events" e "retries a failed attempt with the same event bytes and identity, verifiable by the receiver"                                                                                                                                                              |
| Webhook de evento     | **Novo:** `documentsEvents.test.ts` › "keeps one document.event_received when the same event is imported and reprocessed again (#927)"                                                                                                                                                                                                                                             |

Cada teste novo falha quando a garantia é quebrada de propósito: chave do webhook por versão,
hash do original sem conferir, situação apagada na falha.

## Lacunas que ficam

- **Conflito real de transação.** O `convex-test` não reproduz a disputa do Convex, e a falha é
  simulada por lease vencida, não por processo morto. A medição da #924 rodou no Convex local com
  conflitos repetidos (`conflictsRetried`) e sem falha, mas conferiu conclusão, não cada garantia.
- **Reprojeção interrompida.** Se a action `rebuild` morrer sem responder, nada a agenda de novo:
  a projeção fica `pending` até outra publicação, como a de um reprocessamento. O botão de
  reconstruir do console não serve, porque fica desabilitado enquanto ela está `pending`. Vem da
  leitura do código; nenhum teste cobre.
- **Limites do Convex.** Nenhum teste importa uma nota de centenas de itens sob os limites reais
  de leitura; só a medição da #924.

## Limitações conhecidas

- Na revisão medida, com 400 itens ou mais, `importProcessing.verifiedContent` falha e a cópia
  inline permanece ([#924](../924/README.md#defeito-encontrado)). Nada se perde; corrigido na #940.
- Reprocessar uma nota com resultado igual ainda emite `document.updated`. O resultado guarda a
  data da avaliação, então o hash da saída muda a cada vez, embora o fingerprint não mude.
  Observado numa sonda, sem teste fixo. Corrigido depois, na
  [#943](https://github.com/freecorps/freecorpsNFE/issues/943)
  ([WEBHOOKS.md](../../../plataforma/WEBHOOKS.md)).
- Os tempos são da máquina local; o ambiente hospedado não foi medido.

## Custo de manutenção e de reversão

Manter não acrescenta código de produção nem exige reversão. Continua a obrigação de
acompanhar `xml-crypto`, `@xmldom/xmldom`, `xpath` e `libxml2-wasm`, agora com o oráculo e o
`bench:import` para conferir uma atualização.

Uma troca futura custaria mais do que o segundo parser:

- **Na publicação.** O resultado inclui a versão do parser. Uma operação que gravou com o motor
  antigo e retoma com outra versão termina em `PROCESSING_CHANGED`, e o arquivo precisa ser
  reprocessado.
- **Na volta.** As evidências não são apagadas. Um fingerprint divergente no mesmo original
  deixa a nota em `conflict`, e reverter o código não desfaz isso. A única exceção é a recusa
  de um catálogo XSD anterior que não difira em mais nada. Por isso a equivalência se prova
  antes de publicar.

## Quando reabrir

Basta uma destas condições:

1. As transações ficam bem mais rápidas. Na nota de 300 itens, o que está fora da assinatura só
   chega a 10% do lote se ele ficar cerca de 3,3 vezes mais rápido que o medido na #926. Isso é o
   teto teórico; o ganho ainda precisa superar a distância entre as duas bases.
2. Notas de centenas de itens viram a carga comum, ou a reprojeção em massa passa a ter prazo.
3. O `xml-crypto` muda as buscas `xpath` ou a cópia da árvore, ou aceita-se mexer na verificação
   da assinatura, que concentra o custo do motor.
4. Um limite do runtime (tempo, memória, pacote) impede processar uma nota válida.

Uma candidata precisa, nesta ordem, igualar a referência em `bun run xml:oracle --candidate`,
passar nos critérios da #924 com `bench:import --compare` e manter os testes acima. A adoção e a
volta são decisão à parte.
