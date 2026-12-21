# Captura fiscal de NF-e no site hospedado

Data: 22/10/2026 · Status: **Aceita** pelo dono do projeto em 26/10/2026,
com as seis fases cumpridas e a ressalva de governança registrada em
[Aceite de 26/10/2026](#aceite-de-26102026). Proposta pelo mantenedor em
22/10/2026.

O site hospedado (`api.nfe.freecorps.com.br`) é um sandbox: `PRODUCT_ENV`
fixa o ambiente `sandbox` para o deployment inteiro e o perfil `installation`
exige `FISCAL_ENV=disabled`. A leitura real da distribuição de NF-e só existe
no alvo dedicado da #50, operado à mão, com até duas consultas por rodada. A
rodada de 22/10/2026 comprovou
captura e avanço real do NSU em produção. Falta oferecer isso aos clientes
sem um operador da Freecorps em cada consulta.

A captura é só leitura: não emite, não cancela, não manifesta e não gera
evento visível ao emitente. Cada consumidor guarda o próprio NSU, e a fonte
não marca o documento como entregue. Esse é o motivo de esta decisão valer
só para a captura de NF-e e não para a emissão NFS-e. _A consulta continua
assim. Desde a
[emenda de 10/12/2026](#emenda-de-10122026-ciência-da-operação-pelo-console-14),
o site também envia a Ciência da Operação, operação separada da consulta,
pedida por uma pessoa, nota a nota._

## Decisão

### 1. Dois ambientes no mesmo deployment

O site hospedado passa a atender `sandbox` e `production` no mesmo
deployment. O ambiente deixa de ser uma constante do deployment e passa a
ser resolvido em cada pedido:

- **API.** Continua vindo da chave: cada concessão já tem ambientes, e uma
  chave de `sandbox` nunca lê nem grava em `production`.
- **Console.** Um seletor "Sandbox" / "Fiscal" escolhe o ambiente que a
  pessoa vê e opera, como os modos de teste e de produção de um gateway de
  pagamento. O modo fiscal tem marcação visual permanente. O seletor só muda
  a visão: nenhum registro troca de ambiente.
- **Servidor.** Toda função que hoje lê `PRODUCT_ENV` recebe o ambiente como
  argumento validado e o confere contra a empresa (§2) antes de ler ou
  gravar. O cliente envia a intenção; o servidor decide.

Documentos, lotes, operações, streams, exportações, webhooks e uso já
carregam `environment`. Um registro de `sandbox` nunca aparece em
`production`, e o inverso também não, inclusive em downloads, respostas
deduplicadas e eventos de webhook.

### 2. Ambiente fiscal só para empresas liberadas

`production` existe para uma empresa só quando ela tem a captura fiscal
liberada. A liberação segue o modelo do gate de produção da NFS-e
([ADR 0004, §8](0004-motor-de-emissao-nfse.md#8-ambientes-e-gates)):

- **Ligar** vem de um workflow do GitHub Actions, disparado por uma pessoa e
  aprovado por outra, diferente dela, num environment protegido com
  _Prevent self-review_. O registro guarda operador, aprovador, motivo, run,
  tentativa e a referência da autorização escrita do responsável legal da
  empresa, mantida fora do Git.
- **Desligar** vem de um workflow de emergência separado, sem aprovação,
  disparado por uma pessoa autorizada. Desligar nunca abre nada.
- **Nenhum membro, chave de API ou função pública** altera a liberação.

A liberação também exige certificado A1 ativo no cofre com o mesmo CNPJ da
empresa ([ADR 0003](0003-cofre-de-certificados-da-plataforma.md)). Empresas
sem liberação continuam só com `sandbox`; o seletor não mostra o modo fiscal
para elas.

O deployment tem ainda um corte geral: com a captura fiscal desligada por
variável de ambiente, nenhuma empresa consulta a fonte. A variável só fecha;
ela sozinha nunca libera uma empresa.

**Emenda de 22/10/2026: liberação pela própria empresa.** Decisão do
mantenedor (registrada em 22/10/2026). Ela substitui a
forma de ligar descrita acima e mantém o efeito, a emergência e o corte:

- **Ligar** é autoatendimento: o Proprietário ou Administrador da organização,
  com acesso à empresa, ativa a captura fiscal no console. O servidor exige
  empresa declarada de organização aberta, A1 ativo da própria empresa com o
  mesmo CNPJ, o aceite da versão atual dos termos, que substitui a
  autorização escrita, e o intervalo mínimo de 1 a 24 horas. O histórico
  guarda a pessoa e a versão dos termos.
- **Desligar** pela empresa também é no console; sobra a leitura do que foi
  capturado.
- **A Freecorps** retira a captura por um workflow de emergência, sem
  aprovação, que também bloqueia a empresa de ligar de novo; outro workflow,
  também sem aprovação, desfaz o bloqueio sem ligar nada. Ambos só para
  quem está na lista de pessoas autorizadas.
- **Chave do deployment.** A captura fiscal só existe no deployment com
  `FNFE_CAPTURE_FISCAL=enabled`. Sem esse valor, nenhuma empresa liga, e as
  ligadas valem como retiradas: é o corte geral, que falha fechado.

Motivo: o plano do GitHub da Freecorps não oferece revisores obrigatórios em
repositório privado, então a aprovação por outra pessoa no run não é
possível; e a liberação manual por empresa não escala. O risco de 656 e de
LGPD passa a ser declarado e aceito pela empresa nos termos, como em
qualquer integração que ela mesma configura.

> Nota de 03/11/2026: o repositório passou a público, e o plano Free oferece
> revisores obrigatórios de environment em repositório público. A decisão
> acima não muda: a empresa liga e desliga a captura no console, sem
> aprovação no run.

### 3. Escopo do ambiente fiscal no site

No site hospedado, `production` cobre:

- captura de NF-e modelo 55 pela distribuição do Ambiente Nacional
  (`www1.nfe.fazenda.gov.br`, `tpAmb=1`);
- consulta, download e exportação dos documentos capturados, pelo console,
  pela API e pelo SDK;
- webhooks desses documentos e da captura.

Continuam fora:

- **Emissão NFS-e real.** Fica no deployment dedicado da ADR 0004, que não
  muda. O site continua recusando `FNFE_ISSUANCE_ENV`. _Substituído em
  06/12/2026 pela [ADR 0013](0013-emissao-fiscal-no-site.md): a emissão real
  passa ao site, no mesmo modelo de liberação pela empresa._
- **Manifestação do destinatário**, inclusive a ciência da operação. A
  captura entrega o que a fonte oferece sem manifestação; o XML completo que
  não vier fica registrado como limite. _Alterado em 10/12/2026 pela
  [emenda da Ciência da Operação](#emenda-de-10122026-ciência-da-operação-pelo-console-14):
  a ciência, e só ela, passa ao site, por pedido de uma pessoa, nota a nota;
  as outras manifestações continuam fora._
- **Importação manual de XML em `production`.** Fica para decisão posterior,
  porque um XML importado não prova a origem fiscal.
- **Homologação** no site. Ela continua só no alvo dedicado da #50.

### 4. Consulta automática

Com a empresa liberada e o certificado ativo, a captura fiscal roda sem
ação manual, agendada por stream a partir de `nextAllowedAt`. As regras da
[captura](../plataforma/CAPTURE.md#coordenação-e-recuperação) continuam,
sem o limite de duas consultas da prova:

- **Fila pendente** (`ultNSU < maxNSU`): próxima consulta depois de um
  segundo, até alcançar o fim da fila.
- **Fim da fila**: espera de pelo menos uma hora. Cada empresa tem um
  intervalo mínimo, uma hora por padrão, que a liberação pode aumentar até
  24 horas quando a empresa tem outros consumidores da distribuição (ERP,
  contador, outro integrador).
- **656**: a captura para em atenção, gera alerta e não tenta de novo
  sozinha. A retomada é manual, depois de pelo menos uma hora.
- **Recuperação** por `consNSU`: no máximo uma consulta por hora.
- **Resultado incerto, integridade e lacunas** seguem a tabela existente,
  sem editar NSU nem antecipar a janela.

O agendamento é por stream e não liga os crons gerais do site, que
continuam com `FNFE_CRONS=off` até decisão própria.

### 5. O que permanece

- Um único responsável interno por CNPJ, ambiente e serviço, entre
  organizações e projetos (`STREAM_CONFLICT`).
- O alvo dedicado da #50 e o runner manual continuam para provas; a política
  `FNFE_FISCAL_PROOF` não é usada no site.
- Certificados, senhas e chaves ficam no cofre ou no ambiente apropriado,
  fora de código, logs e fixtures.
- Retenção e guarda dos documentos reais seguem
  [RETENTION.md](../plataforma/RETENTION.md).

## Divergências com regras atuais

Esta decisão altera, para a captura de NF-e, regras escritas antes dela. A
mudança de cada documento entra na PR que implementar a parte
correspondente:

- **AGENTS.md, regra 5**: "O perfil hospedado é sandbox, com transporte
  fiscal desativado e crons desligados". Passa a valer para tudo, exceto a
  captura fiscal das empresas liberadas.
- **ADR 0004, emenda de 21/10/2026**: "O sandbox hospedado atende várias
  organizações e não vira produção por configuração". Continua valendo para
  a emissão. Para a captura, o site atende `production` por liberação de
  empresa (§2), e não por configuração do deployment.
- **CAPTURE.md**: "A instalação hospedada continua com
  `FISCAL_ENV=disabled`" e o painel restrito ao sandbox.
- **`requirePlatformEnvironment`**: o perfil `installation` exige
  `FISCAL_ENV=disabled`, e `PRODUCT_ENV` é um valor único do deployment.

## Fases

Seis fases, todas cumpridas no [aceite](#aceite-de-26102026): ADR,
ambiente por pedido com testes de isolamento em cada entrada, liberação por
empresa, transporte real e agenda no site, seletor no console e primeira
empresa liberada com evidência em produção.

## Consequências

- O site passa a guardar documentos fiscais reais de clientes. Vazamento
  entre ambientes vira falha de segurança, e não só de produto; os testes da
  fase 2 são requisito de lançamento.
- A chave de deploy do site, que já existe no GitHub para publicar, passa a
  servir também os workflows de liberação. Valem os mesmos requisitos da
  ADR 0004: environments limitados à branch padrão protegida, revisão
  obrigatória na `main` e `CODEOWNERS` em `.github/workflows`.
- Consultas concorrentes de outros sistemas ao mesmo CNPJ podem gerar 656,
  que bloqueia a distribuição para todos, inclusive para o contador da
  empresa. O intervalo mínimo e a parada sem nova tentativa reduzem esse
  risco, mas não o eliminam.
- Uma empresa sem consulta por 60 dias pode ter a geração de NSU suspensa
  pela fonte; a consulta automática evita isso enquanto a liberação estiver
  ligada.

## Nota de 23/10/2026: a `main` sem proteção e o `CODEOWNERS` sem efeito

Registrada na #424: no plano Free com repositório privado, a `main` não
tinha proteção nem ruleset, o `CODEOWNERS` não impedia merge sem revisão e
os environments não tinham revisores obrigatórios, por isso a parada geral
religa sem aprovação; a nota propôs assinar o GitHub Team ou um gate na
publicação. Desde 03/11/2026 o repositório é público e a `main` tem ruleset
([estado conferido](../operacao/emissao-nfse.md#proteções-do-github)).

## Adendo de 23/10/2026: lacunas, recuperação em lote e perda aceita

Registrado pelo mantenedor na #419. Não reescreve a decisão; muda dois
pontos do §4 e da tabela da captura, pelos motivos abaixo.

**Divergência 1, §4: "Recuperação por `consNSU`: no máximo uma consulta por
hora".** A NT 2014.002 v1.40 limita `consNSU` e `consChNFe` somados a 20
consultas por hora (§3.11.4.2) e só manda esperar uma hora depois de um 137
ou do fim da fila em `distNSU` (§3.5, §3.11.4.1) e depois de um 656. Uma
consulta por hora não vinha da fonte, e uma lacuna de algumas centenas de NSU
levava dias. A recuperação passa a encadear `consNSU` um segundo depois do
outro, até 6 por stream em qualquer hora deslizante, um terço do limite da
NT, porque a NT bloqueia o CNPJ (não só o stream) e os outros sistemas da
empresa somam a mesma cota; a NT não diz se a hora é cheia ou deslizante, e
a deslizante nunca passa de 6 em hora nenhuma do relógio. Depois de um 656
do stream, o teto cai para 3 por hora durante 24 h, registrado em
`captureAudit` como `recovery_backoff`. A NT não recomenda ritmo, e o
`distNSU` não entra nesse limite (§3.11.4.1 tem regras próprias). Ela espera
só quando esse orçamento, o teto do site ou a fonte pedem.

**Divergência 2, §4 e CAPTURE.md: "lacunas seguem a tabela existente, sem
editar NSU", e "não há comando para pular documento nem editar o cursor".**
Uma captura parada mais de 90 dias volta com uma lacuna que a fonte não tem
mais (§3, §3.5 e §3.6: 90 dias desde a recepção; o 137 do `consNSU` é NSU a
desconsiderar). Sem saída, ela ficava presa para sempre. Passa a existir uma
única ação que move o checkpoint sem documento recebido, "Aceitar a perda e
continuar": só no console, só Proprietário ou Administrador, só depois de a
recuperação localizar o limite do trecho perdido, com a confirmação do
intervalo e da versão do stream, e com o registro `history_limited` de quem,
quando e qual intervalo. Ela não vale para integridade, não apaga evidência e
não existe na API: uma perda fiscal é decisão de uma pessoa com papel, não de
uma chave.

O restante do §4 continua: 656 em atenção sem nova tentativa, fim da fila
com o intervalo da empresa, agendamento por stream sem cron. Detalhes em
[CAPTURE.md](../plataforma/CAPTURE.md#lacunas-e-histórico-limitado-419).

_Em 26/10/2026, a [ADR 0008](0008-perda-fiscal-em-captura-de-integracao.md)
mudou dois pontos da Divergência 2: só o Proprietário aceita, com motivo
obrigatório gravado no `history_limited`, em toda captura; e a ação vale
também na captura de integração, ainda só no console, com o evento
`connection.history_limited` para a integração. A ação continua fora da API._

## Aceite de 26/10/2026

Registrado pelo dono do projeto na #430. A decisão acima
não muda; esta seção diz em que estado ela foi aceita.

**As seis fases estão cumpridas.** A fase 6 tem recibo lido do deployment:
liberação pelo console, captura do NSU 0 ao 2551, 69 documentos e a nota
indicada pela empresa conferida pela chave.

**Ressalvas aceitas com a decisão:**

- **Governança.** As Consequências pedem a `main` protegida, revisão
  obrigatória e `CODEOWNERS` com efeito, e o plano do GitHub de então não
  oferecia nada disso (nota de 23/10/2026). A emenda de 22/10/2026
  continua: os workflows de emergência e de desbloqueio rodam sem aprovação
  no run.
- **Forma do seletor.** Desde 02/11/2026 o console tem o seletor único do
  §1, na lateral, com o nome "Produção" no lugar de "Fiscal", escolhido pelo
  dono do projeto
  ([frontend.md](../desenvolvimento/frontend.md#shell-paleta-e-menu)); antes
  teve abas por tela (#451). O comportamento pedido, ver e operar um ambiente
  por vez sem mudar o ambiente de nenhum registro, é o mesmo.
- **Caminhos sem prova real.** O 656, a recuperação de lacuna e o alerta por
  e-mail estão provados com transporte simulado, não em produção no site.

**Processamento depois da retirada (#420, #499), divergência aberta.** O §2
diz que, ao desligar, "sobra a leitura do que foi capturado". Em Produção do
site, a #420 manteve depois da retirada o processamento automático dos
envelopes já recebidos (`capture-processing` em
`platform/convex/lib/environmentAccess.ts`), que sem ele ficariam escondidos
para sempre atrás do checkpoint; e a #499 deixa owner, admin ou operator
iniciar o reprocessamento de recusas técnicas dos originais já guardados,
que viram documentos e podem gerar `document.event_received`. Nenhum dos dois
consulta a fonte, abre o cofre ou vale para empresa nunca liberada. Manter
isso, ou restringir o pedido a enquanto a liberação vale, é decisão do dono
do projeto.

## Decisões da #424 em 26/10/2026

Registradas pelo dono do projeto.

1. **Compensação: o gate na publicação.** O `deploy.yml` não publicaria um
   commit que tocasse um caminho do `CODEOWNERS` sem a aprovação de outro
   dono. Retirada em 03/11/2026 (abaixo).
2. **Passo 8 do ensaio, dispensado.** O repositório tem só duas contas, as
   duas em `authorizedActors`. Não há ator real fora da lista para disparar
   os workflows. A recusa `ACTOR_NOT_AUTHORIZED` fica provada pelo teste de
   `scripts/deploy/capture-release.test.ts` e pelo
   ensaio local de 25/10. O
   passo volta quando uma terceira pessoa tiver escrita no repositório.

## Nota de 26/10/2026: um dono só no gate da publicação

Por decisão do dono do projeto, o `CODEOWNERS` passou a listar só ele, e o
`workflow_dispatch` dele no `Deploy production` passou a aprovar o SHA
inteiro; como os agentes usam a conta dele, um dispatch de agente valeria
como a aprovação dele.

## Nota de 03/11/2026: a publicação sem gate humano

Registrada por decisão do dono do projeto. Retira a compensação da decisão 1
das [Decisões da #424](#decisões-da-424-em-26102026); não muda o resto desta
ADR. O merge na `main` passa a publicar sozinho, como nos outros projetos
da Freecorps, e nenhum gate confere a aprovação dos commits que tocam um
caminho do `CODEOWNERS` antes de publicar. Saem `scripts/lib/owner-review.mjs`,
o job `Owner review` do `deploy.yml` e a chamada no preflight do
publicador.

Divergência com as Consequências: elas pedem revisão obrigatória na `main` e
`CODEOWNERS` com efeito, e a decisão 1 era o que restava disso. O ruleset da
`main` exige PR, os checks `Validate` e `Public scan` e conversas
resolvidas, com 0 aprovações; o `CODEOWNERS` só pede a revisão. Um commit
que altere o transporte da captura, o runner ou o publicador chega à
produção no merge, sem outra pessoa ver a mudança. Os workflows que abrem a
captura e o gate fiscal da emissão continuam com as próprias travas
(`authorizedActors`, revisores obrigatórios dos environments da NFS-e).

## Emenda de 10/12/2026: Ciência da Operação pelo console (#14)

Aceita pelo dono do projeto em 10/12/2026, com as respostas ao
[levantamento da #14](https://github.com/freecorps/freecorpsNFE/issues/14#issuecomment-7590510063).
Muda o §3 desta ADR só no que segue; o resto da decisão continua. A frase de
abertura ("não manifesta e não gera evento visível ao emitente") segue
válida para a consulta e ganhou uma nota que aponta para esta emenda.

**Contexto.** Quando a empresa é destinatária e ninguém registrou uma
manifestação, a distribuição entrega só o resumo da nota (`resNFe`): chave,
emitente, data, valor e situação, sem itens, impostos por item, transporte
nem pagamento. Na fase 6, das 69 notas capturadas, uma veio só como resumo.
Hoje a empresa precisa dar ciência fora do sistema e esperar a consulta
seguinte. A recuperação por chave (`consChNFe`, #557) já busca a nota
completa sem mover o cursor da captura; falta o evento que a libera.

**Decisão.** O site passa a enviar a **Ciência da Operação** (evento
`210210`) ao `NFeRecepcaoEvento` do Ambiente Nacional, em nome da empresa,
assinada com o A1 dela, nestas condições:

- **Só a ciência.** Confirmação da Operação, Desconhecimento e Operação não
  Realizada continuam fora: são conclusivas e têm efeito fiscal para a
  empresa. Esta emenda não abre a emissão de NF-e, que segue a
  [ADR 0016](0016-primeira-emissao-nfe-55.md).
- **Por pedido de uma pessoa, nota a nota.** Proprietário ou Administrador
  da organização, com acesso à empresa, pede no console, no detalhe de uma
  nota de `production` que está só com o resumo. Não há envio automático,
  em lote nem pela API: um evento fiscal irreversível em nome da empresa é
  decisão de uma pessoa com papel, não de uma chave, como a perda aceita da
  [ADR 0008](0008-perda-fiscal-em-captura-de-integracao.md). Antes de
  enviar, a tela diz que o evento é irreversível e que o emitente vê a
  manifestação.
- **Só com a captura liberada.** A empresa precisa da liberação do §2 em
  vigor e de A1 ativo do mesmo CNPJ base do destinatário da nota.
- **Termos próprios.** A ciência tem uma família de termos própria
  (`ciencia-operacao-AAAA-MM-DD`), aceita uma vez por empresa, por um
  Proprietário ou Administrador, antes da primeira ciência, com pessoa,
  versão e SHA-256 registrados. Os termos da captura não mudam, e as
  empresas já liberadas não precisam aceitá-los de novo para continuar a
  captura.
- **Dois cortes, que só fecham.** O envio exige `FNFE_CAPTURE_FISCAL=enabled`
  e uma chave própria, `FNFE_MANIFEST_FISCAL=enabled`. Sem a segunda, a
  ciência para e a captura continua. Nenhuma das duas libera uma empresa
  sozinha.
- **Sem cota própria do plano.** A nota já contou na cota do plano
  ([USAGE.md](../plataforma/USAGE.md)) quando chegou como resumo, e a
  ciência não consome outra. A recuperação por chave que busca a nota
  completa depois dela continua com a cobrança que já tem. O limite de uso
  do `NFeRecepcaoEvento` no fisco é outra coisa: a NT 2014.002 limita a
  distribuição (`consNSU` e `consChNFe`), não o serviço de eventos, e a #590
  confirma na documentação do serviço se há limite próprio antes de enviar,
  tratando-o como caso do envio, sem gastar o orçamento da captura.
- **Uma ciência por nota.** A chave de idempotência é a organização, a
  empresa, o ambiente e a chave de acesso, com `nSeqEvento=1`. Um pedido
  repetido devolve o registro existente, sem novo envio.
- **Timeout é incerto.** Erro de transporte ou resposta ilegível deixa a
  ciência em "resultado incerto", e um novo pedido da mesma nota não envia
  outro evento: só a reconciliação age. A reconciliação reenvia **o mesmo
  evento** (mesmo `Id`, `ID210210<chave>01`), porque é a consulta disponível
  sem efeito novo: o fisco recusa a segunda ciência da mesma nota com `573`
  (duplicidade de evento). `135` e `136` registram a ciência; `573` conta
  como ciência já feita, sem erro; outra rejeição encerra com o código. Nunca
  se envia outro tipo de evento nem outro `nSeqEvento` para conferir.
- **Histórico.** O evento assinado e o retorno ficam guardados como
  originais. O resumo continua; a nota completa que a recuperação por chave
  trouxer depois vira nova versão do documento, sem apagar o resumo.
- **Auditoria.** `certificateAudit` com a ação `manifest-production`, o
  protocolo e a pessoa que pediu.
- **Sandbox.** No ambiente `sandbox` o transporte é simulado e nada chega ao
  fisco, como na captura.

**Divergências e entrega.** A #590 ajustou AGENTS.md (regra 5), CAPTURE.md e
o runbook (corte `FNFE_MANIFEST_FISCAL`); os termos da captura
(`captura-fiscal-2026-10-22`) continuam dizendo que a consulta não manifesta,
o que segue verdade, e a ciência tem termos próprios. Enquanto o dono não
ligar `FNFE_MANIFEST_FISCAL`, o site não envia nenhum evento; a prova real
numa nota escolhida por ele é a #591.

**Rejeição definitiva, decidida em 19/12/2026.** Depois que o fisco rejeita o
evento, a mesma nota não aceita novo pedido.

**Precisões da implementação (#590), aceitas pelo dono em 19/12/2026.** O código
segue estas leituras da emenda:

- **Rejeição depois de um envio incerto mantém a incerteza.** "Outra rejeição
  encerra com o código" vale para o pedido; o desfecho da nota só é rejeitado
  quando nenhum envio anterior pode ter chegado.
- **Lote não processado não é rejeição.** Sem retorno do evento, nada foi
  registrado, e a pessoa pode pedir de novo.
- **A assinatura antiga pode deixar a incerteza aberta.** Com resultado incerto
  o reenvio leva os mesmos bytes; se o A1 que os assinou vencer e o fisco
  recusá-los, o site não tem como fechar o resultado.
- **O sandbox do site não oferece a ação.** A simulação da emenda fica no perfil
  local e nos testes, porque no site não há nota real por trás.

**Consequências.** É a primeira escrita na Receita em nome do cliente pelo
site, fora da emissão NFS-e. O emitente da nota vê a ciência. Um erro no
gate ou na idempotência gera um evento real e irreversível; por isso o envio
exige pessoa, termos, liberação, A1 e os dois cortes, e o resultado incerto
nunca vira um segundo evento diferente.
