# Armadilhas do freecorpsNFE

Defeitos reais apontados em PRs mergeadas que podem voltar em outro lugar.
Confira o diff contra cada padrão que ele toca. O número entre parênteses é a
PR onde o defeito apareceu.

## Estado incerto e guardas

1. **Inconclusivo tratado como "não" (#418, #103, #385).** Um valor de três
   estados (`true`, `false`, `null` para "não sei") cai no ramo `false` de um
   ternário ou `if`. O caso real: a consulta à Sefin inconclusiva virou "não
   cancelada" e gerou aviso de divergência. Também: falha ao ler a identidade
   de um processo tratada como "processo terminou"; campo ausente num boletim
   PTAX tratado como "sem boletim", buscando cotação de outro dia. Confira que
   `null`, timeout e erro de leitura têm ramo próprio.
2. **Guarda aplicada a um ramo só (#418).** A correção prova "este registro é
   desta emissão" num ramo (`events.kind === "none"`) e esquece o outro (eventos
   encontrados de outra nota). Quando uma guarda de identidade entra, ela vem
   antes de todo ramo que usa o registro.
3. **Valor descartado em silêncio (#428).** Um snapshot com a opção ligada e o
   dado ausente gera o XML sem o campo, em vez de recusar. Dado obrigatório
   para uma opção ativa falha com erro, não some.
4. **Gate lido em mais de um lugar (#302).** O console reimplementou
   `requireProductionGate` e tratou `cut` e `blocked` como "desativada para
   esta empresa". Estado de liberação vem de uma fonte única no servidor.
5. **Perfil da plataforma que lança onde devia pausar (#295).** Trocar a
   leitura direta de variáveis por `requirePlatformEnvironment()` fez um
   caminho interno (outbox, prova local) lançar em vez de responder recusa ou
   pausa. Confira o que cada chamador espera quando o perfil falta.

## Retentativa, filas e cobrança

6. **Retomada que pula o registro de progresso (#315).** Quando toda a fatia já
   foi processada (o caso da repetição pelo watchdog), um `return` antecipado
   pula o `patch` que avança o lote, e a fila repete para sempre. Trace a
   segunda execução de cada laço idempotente.
7. **Segunda passada sobrescreve a primeira (#404).** Um laço que liquida várias
   linhas do mesmo PaymentIntent lê de novo o estado já alterado pela primeira
   iteração e grava outro desfecho. Confira laços que releem o que acabaram de
   mudar.
8. **Estado intermediário que já tem efeito (#389).** Uma linha `queued` que já
   tem `issuanceId` foi tratada como retida, e o estorno marcou como ignorada
   uma cobrança com NFS-e emitida. Confira janelas entre criar o efeito e
   marcar o estado.
9. **Back-fill que reabre linhas terminais (#389).** O preenchimento retroativo
   alcançou linhas já `ignored`/estornadas e as devolveu ao fluxo. Back-fill
   filtra por estado.
10. **Escopo de modo esquecido (#412, #414).** Limpar `syncRetry` em todas as
    contas da organização apagou o da conta `livemode` oposta; o valor "já pago"
    foi tirado do plano em vigor sem conferir que é da mesma assinatura. Toda
    escrita e comparação de cobrança fica no mesmo modo e na mesma assinatura.
11. **Pegar N e depois filtrar (#412).** `take(100)` seguido de filtro
    (`resolvedBy`) esconde o pendente atrás de 100 já tratados. O filtro vai no
    índice ou na condição antes do limite.
12. **`await` esquecido numa mutation (#389).** Uma função `async` que insere
    devolvida sem `await` pode perder a escrita. Todo `ctx.db.*` e helper async
    numa mutation é aguardado.
13. **`try/catch` removido de efeito externo (#220, #203, #357).** Sem o
    `try`, um erro do provedor de e-mail rejeitou antes de registrar o desfecho
    incerto; um erro na limpeza abortou as limpezas seguintes e o relatório.
    Efeito externo termina em `sent`, `failed` ou `uncertain`, e laço de limpeza
    trata cada item.

## Console

14. **Valor congelado na montagem ou antes do `await` (#416, #356).** `useState(clock)`
    num componente do shell, que não desmonta, deixou os alertas com a data de
    quando a aba abriu. Um `revert` depois de `await` leu `ticked`/`copied` de um
    render antigo. Confira estado lido em closure que sobrevive à navegação ou a
    uma espera.
15. **Rótulo renomeado sem atualizar e2e e docs (#416, #220, #296).** O botão
    virou "Salvar nome" e o e2e continuou clicando em "Salvar configurações";
    comandos removidos continuaram nos runbooks. Procure o texto antigo em
    `apps/console/e2e/`, `apps/docs/content/` e `docs/`.
16. **Contagem que promete o que a outra tela não mostra (#416).** "Ver as
    outras N no Início" apontou para itens que o Início corta no mesmo limite.
    Duas telas com o mesmo `MAX_*` e a mesma ordenação mostram a mesma fatia.
17. **Campo de rascunho com tipo frouxo (#385).** Campo de enum declarado
    `text` em `apps/console/src/lib/form-drafts.ts` aceita qualquer string de um
    rascunho recuperado. Enum é `choice`.

## Documentos fiscais e PDF

18. **Ordem de desenho cobre a marca d'água (#410).** No PDF, o que é
    desenhado depois fica por cima: listras e cabeçalho opacos cobriram "NF-e
    CANCELADA". Marca de status é desenhada por último ou sobre fundo
    transparente.
19. **QR sem margem (#270).** Tirar a zona de silêncio e o fundo branco do QR
    sobre área sombreada atrapalha a leitura por câmera.
20. **Verificação de XML contornada por BOM (#175).** Uma checagem ancorada em
    `^<?xml` deixa passar o documento com BOM, que o parser do fisco aceita.
    Checagens de prólogo removem o BOM antes.

## Segredos e scripts

21. **Redação de segredo com borda ou tamanho errado (#375, #374).** Regex com
    `\b` não acha a chave colada numa palavra; valor curto (`true`, `1`) usado
    como segredo destrói a saída; o hook de credenciais deixou passar o nome da
    tabela colado em `>`, `)` ou crase. Teste a redação com o segredo colado em
    letra, pontuação e no fim da linha.
22. **Número de argumento sem validar (#193, #103, #245).** `x || 1` trata `0`
    como `1`; `Number(flag)` sem valor vira `NaN` e o laço de espera termina na
    hora; `--labels` sem valor vira lista vazia. Valide com
    `Number.isFinite` e recuse flag sem valor.
23. **`status === 0` com `error` (#375).** `spawnSync` pode devolver status 0
    junto de `error` (saída truncada). Sucesso exige os dois.

## Testes

24. **Teste que não pega a regressão que motivou ele (#403, #295, #231, #296,
    #292).** O slug do teste mantinha acentos como a âncora errada; a busca por
    `process.env.X` não via `process.env["X"]`; `undefined !== undefined` passou
    sem `requestId`; regex com `.*` pulou elementos; o oráculo de isolamento
    ignorou cabeçalhos. Pergunte: se a guarda sumir, este teste falha?
25. **Afirmação maior que a evidência (#355, #351, #294).** O texto disse que a
    calculadora confirmou códigos que a própria evidência recusa; o README da
    evidência ficou "Pendente" enquanto o código já tratava como aceito; um
    marcador de prova citou um teste que não afirma a regra. Documento e
    evidência dizem o mesmo que o código.
