# Capturas de NF-e e de NFS-e no site: ligar e desligar

A captura real de NF-e no site (`api.nfe.freecorps.com.br`, deployment
Convex `elated-possum-295`) depende de duas variáveis do deployment. Ela só
lê a distribuição de NF-e: não emite, não cancela e não manifesta. A
[Ciência da Operação](#ciência-da-operação) tem uma terceira. O contrato
está em [CAPTURE.md](../plataforma/CAPTURE.md#liberação-fiscal-no-site) e na
[ADR 0007](../adr/0007-captura-fiscal-no-site.md).

**Ligada desde 22/10/2026**: `FNFE_CAPTURE_FISCAL=enabled` e
`FNFE_CAPTURE_TRANSPORT=sefaz`. Conferir a qualquer momento no resumo do
deployment, com a deploy key do site
([`operatorSummary:deployment`](deploy-producao.md#perfil-e-chaves-fiscais-do-site));
o `/health` público só diz `status` e `sha`. `captureFiscal` diz:

- `enabled`: as duas variáveis ligadas e nenhuma parada geral;
- `halted`: as duas variáveis ligadas, mas a parada geral do GitHub está
  valendo;
- `disabled`: falta uma das variáveis.

Só o workflow **Fiscal capture** (`capture-fiscal.yml`), disparado por quem
está em `deploy/issuance-gate.json`, muda a situação de uma empresa ou a
parada geral. Ele não pede aprovação. Em **Actions → Fiscal capture → Run
workflow**, escolha a operação em `operation` e preencha só as entradas
dela; uma entrada que a operação não recebe recusa o run com
`INPUT_UNEXPECTED`, antes de qualquer chamada. O padrão é `list`, que não
muda nada.

| Operação             | Faz                                 | Entradas                                        |
| -------------------- | ----------------------------------- | ----------------------------------------------- |
| `list`               | Lista as empresas com liberação     | nenhuma                                         |
| `alert_test`         | Manda um e-mail de teste do alerta  | nenhuma                                         |
| `emergency_withdraw` | Desliga e bloqueia uma empresa      | `company`, `organization_id` opcional, `reason` |
| `unblock`            | Tira o bloqueio de uma empresa      | `company`, `organization_id` opcional, `reason` |
| `halt`               | Para a captura de todas as empresas | `reason`                                        |
| `resume`             | Desfaz a parada geral               | `reason`                                        |

As mesmas quatro mudanças existem para a [captura NFS-e](#captura-nfs-e),
com o prefixo `nfse_`.

## Preparar o deployment

Para montar a captura num deployment do site do zero (já feito no site atual):

1. Criar no GitHub o environment `capture-fiscal-emergency`, limitado à
   branch `main`, e gravar nele `FNFE_SITE_DEPLOY_KEY`, uma deploy key de
   produção do deployment do site (`deploy/platform-release.json`), nunca no
   repositório.
2. Gravar `FNFE_CAPTURE_FISCAL=enabled` para que a seção apareça no console e
   as empresas possam ligar.
3. Gravar `FNFE_CAPTURE_TRANSPORT=sefaz` só quando a primeira empresa estiver
   pronta, e conferir `captureFiscal: "enabled"` no resumo do deployment.
4. Gravar `FNFE_CAPTURE_ALERT_EMAIL` com os endereços operacionais e provar a
   chegada pelo [teste do e-mail](#testar-o-e-mail-dos-alertas).
5. [Ensaiar os workflows](#ensaio-dos-workflows).

## Desligar tudo agora

Qualquer uma das opções basta. Nenhuma apaga documentos já capturados nem
muda a liberação das empresas, e o que a última consulta já recebeu ainda
aparece em Documentos e na exportação (#420).

1. **GitHub, sem editar variável**: **Actions → Fiscal capture → Run
   workflow**, com `operation` em `halt` e o motivo, sem `company`. Ele grava a parada geral no banco
   do site, e nenhuma empresa consulta a Receita: cada consulta é adiada em
   uma hora, sem gastar cota nem janela, e o cofre recusa abrir. Os streams
   continuam ativos, sem alerta nem webhook para o cliente, e o console
   mostra "Parada pela Freecorps". Segue mesmo sem o resumo do deployment confirmar o site, com
   um aviso no run (veja abaixo). Confira `captureFiscal: "halted"` no
   resumo do deployment.
2. **Painel do Convex**, quando o GitHub ou o Actions estiverem fora: abra o
   projeto, escolha o deployment de produção `elated-possum-295`, vá em
   **Settings → Environment Variables**, apague `FNFE_CAPTURE_TRANSPORT` e
   salve. As consultas à Receita param na hora; as empresas continuam
   ativadas no console.
3. **Para desligar também a seção do console**, apague ainda
   `FNFE_CAPTURE_FISCAL`. As empresas ativadas passam a valer como
   desligadas, só com leitura.
4. **Pelo terminal**, com acesso ao projeto:

   ```sh
   cd platform
   bunx convex env remove FNFE_CAPTURE_TRANSPORT --deployment elated-possum-295
   ```

Depois das opções 2 a 4, confira `captureFiscal: "disabled"` no resumo do
deployment.

**O corte por variável não é uma pausa limpa.** Cada empresa cuja consulta
chega à vez durante o corte entra em "Captura precisa de atenção": sai o
webhook `connection.attention_required` para os destinos do projeto dono da
captura, a Freecorps recebe um alerta `attention`, e a captura só volta
quando alguém clica em **Retomar captura** ([ligar de novo](#ligar-de-novo)). Por isso, com o GitHub no ar,
use a opção 1. Não apague as variáveis por cima da parada geral: a parada
geral só adia, mas a variável ausente vale primeiro e põe a captura em
atenção do mesmo jeito.

**Consulta já enviada no momento do corte.** Com a parada geral ou sem
`FNFE_CAPTURE_TRANSPORT`, ela termina e grava o que a Receita respondeu. Sem
`FNFE_CAPTURE_FISCAL`, a resposta é descartada como incerta e a captura entra
em atenção com `ACCESS_REVOKED`; depois de **Retomar captura**, a primeira
consulta confere o que a Receita tinha respondido antes de seguir. Nada a
fazer à mão além da retomada.

## Ciência da Operação

`FNFE_MANIFEST_FISCAL=enabled` deixa um Proprietário ou Administrador registrar
a [Ciência da Operação](../plataforma/CAPTURE.md#ciência-da-operação-590) de uma
nota recebida em Produção. **Está desligada**; quem liga é o mantenedor, na
#591, com uma nota escolhida por ele. Ela só vale com as duas variáveis da
captura ligadas, então qualquer corte de [desligar tudo](#desligar-tudo-agora)
também para a ciência, inclusive a parada geral.

Para cortar só a ciência, com a captura no ar, apague a variável no painel do
Convex ou pelo terminal:

```sh
cd platform
bunx convex env remove FNFE_MANIFEST_FISCAL --deployment elated-possum-295
```

Confira `manifestFiscal: "disabled"` no resumo do deployment. Depois do corte
nenhum envio novo é marcado e a operação que chega à vez encerra com
`MANIFESTATION_DISABLED`. Uma chamada já marcada ainda pode sair nos segundos
seguintes, e grava o que o fisco respondeu. O evento já registrado não se desfaz. Uma nota que ficou com
resultado incerto só pode ser conferida depois que a variável voltar.

## Desligar só uma empresa

- **A própria empresa**: Proprietário ou Administrador, na aba Captura da
  empresa, cartão Captura de NF-e (Produção) › **Desativar**, e confirmar no
  diálogo. Para consultar menos, sem desligar, **Alterar intervalo** na mesma
  linha.
- **A Freecorps, em emergência**: no GitHub, **Actions → Fiscal capture →
  Run workflow**, com `operation` em `emergency_withdraw`. Em `company`, o id da empresa no
  Convex ([onde achar](#onde-achar-os-ids)); em `organization_id`,
  opcional, o id da organização, para conferir; e o motivo. Os inputs de um
  run são públicos: o CNPJ é recusado, e o motivo não leva nome, CNPJ nem
  dado de cliente. Ele desliga, pausa o stream de produção e impede a
  empresa de religar.
- **Desbloquear**: **Actions → Fiscal capture**, com `operation` em
  `unblock` e as mesmas entradas. Ele só tira o bloqueio: não liga nem desliga a captura, e é
  recusado (`CAPTURE_RELEASE_NOT_BLOCKED`) para empresa que não está
  bloqueada. Depois, a empresa liga de novo no console e alguém com acesso
  clica em **Retomar captura**: a captura não volta sozinha, e a consulta
  retomada parte do NSU onde parou.
- **Repetir** a emergência é seguro: grava outra linha no histórico e não
  mexe de novo no stream nem emite outro webhook. Repetir o desbloqueio é
  recusado, sem gravar nada.

### Onde achar os ids

A emergência e o desbloqueio aceitam só o id da empresa em `company`: os
inputs de um run ficam públicos no repositório, e um CNPJ é recusado com
`INPUT_INVALID` antes de qualquer chamada.

1. Ache o id por um destes caminhos, na ordem:
   - **Pelo cliente.** Na aba Captura da empresa, cartão Captura de NF-e
     (Produção), o trecho recolhido **Referências para o suporte** mostra a
     **Referência da organização** e a **Referência da empresa**, com botão de copiar, a
     qualquer papel que vê a empresa.
   - **Pela lista.** Rode [a lista](#listar-as-empresas-liberadas) e baixe o
     artefato `capture-fiscal-list-<run>-<tentativa>`. O `receipt.json`
     traz, por empresa com liberação, o `organizationId` e o `companyId`. O
     nome está só no `receipt.full.json.age`, cifrado para os custodiantes de
     `deploy/offsite-backup.json`: um custodiante o decifra fora do
     repositório, com `age -d -i <identidade> receipt.full.json.age`, e
     escolhe pelo nome. A lista não traz o CNPJ.
   - **Pelo painel do Convex**, só lendo, no deployment `elated-possum-295`:
     em **Data**, tabela `companies`, filtre `cnpj` pelos 14 dígitos sem
     pontuação. Cada linha mostra o `_id` da empresa e o `organizationId`;
     o nome da organização está na tabela `organizations`, pelo `_id`.
2. Dispare com o id em `company`. Esperado: run verde, com `companyId` e
   `organizationId` no log.

## Resumo do deployment sem confirmação

Antes de chamar a função da operação, o runner lê com a deploy key o resumo do
deployment (`operatorSummary:deployment`) e confere que ele responde como o
site (`installation`, `sandbox`).

- **Emergência e parada geral** seguem mesmo sem essa confirmação, com o
  aviso "Health não confirmado" no run e `health: "unverified"` no recibo. O
  site fora do ar ou mal configurado é justamente quando parar importa; a
  deploy key continua presa ao deployment do plano, e a função do Convex
  recusa um deployment que não seja o site
  (`CAPTURE_RELEASE_DEPLOYMENT_DENIED`). Parar nunca abre nada.
- **Desbloqueio e religar** continuam recusando (`DEPLOYMENT_NOT_SITE`):
  eles deixam algo voltar a rodar e só seguem quando o site responde como
  ele mesmo.

## Ligar de novo

O caminho depende de como a captura foi desligada. Confira antes no
resumo do deployment: `halted` é a parada geral; `disabled` é o corte por variável.

### Depois da parada geral

1. Em Actions, rode **Fiscal capture** com `operation` em `resume` e o
   motivo.
2. Confira `captureFiscal: "enabled"` no resumo do deployment.
   - Run vermelho com `CAPTURE_FISCAL_NOT_HALTED`: não havia parada; nada a
     fazer.
   - Run vermelho com `DEPLOYMENT_NOT_SITE`: o resumo do deployment não
     confirma o site. O religar só segue com o site respondendo como ele
     mesmo; resolva isso primeiro.
   - Resumo em `disabled`: falta uma das variáveis, e o religar não as
     grava. Siga [depois do corte por variável](#depois-do-corte-por-variável).
3. Nada mais. Cada stream consulta na próxima checagem, em até uma hora,
   respeitando a janela da fonte, e nenhum cliente precisa agir. O religar não
   libera nenhuma empresa que estava desativada.

### Depois do corte por variável

1. Grave as duas variáveis no mesmo lugar em que foram apagadas: no painel do
   Convex, `FNFE_CAPTURE_FISCAL` = `enabled` e `FNFE_CAPTURE_TRANSPORT` =
   `sefaz`; ou pelo terminal:

   ```sh
   cd platform
   bunx convex env set FNFE_CAPTURE_FISCAL enabled --deployment elated-possum-295
   bunx convex env set FNFE_CAPTURE_TRANSPORT sefaz --deployment elated-possum-295
   ```

2. Confira `captureFiscal: "enabled"` no resumo do deployment. Se vier
   `disabled`,
   confira o valor exato das duas, sem espaço nem maiúscula. Se vier
   `halted`, a parada geral também vale: siga antes
   [depois da parada geral](#depois-da-parada-geral) e volte ao passo 3.
3. Rode [a lista](#listar-as-empresas-liberadas). Cada empresa com
   `release: "released"` cai num destes casos:
   - `stream: "active"`: a consulta dela não chegou à vez durante o corte e
     segue sozinha. Nada a fazer.
   - `stream: "attention"` com `code` `FISCAL_TRANSPORT_DISABLED` (faltou
     `FNFE_CAPTURE_TRANSPORT`) ou `ACCESS_REVOKED` (faltou
     `FNFE_CAPTURE_FISCAL`): a consulta chegou à vez durante o corte. Religar
     as variáveis não a retoma, nem o workflow de religar da parada geral, e
     o servidor não confere de novo esses dois códigos sozinho.
4. Cada empresa em atenção retoma por conta própria: alguém com acesso
   (Proprietário, Administrador ou Operador da empresa) abre a aba Captura,
   cartão Captura de NF-e (Produção), e clica em **Retomar captura**. A
   Freecorps não tem workflow que retome por ela. Com as duas variáveis de
   volta, o console já diz à empresa que a Freecorps pausou a captura e que
   basta retomar (#601); não é preciso explicar o corte a ela. Se a captura
   foi criada por um projeto, quem retoma é o sistema desse projeto, com
   `POST /v1/connections/nfe` e a ação `resume` (#607). A API não diz que foi
   o corte, então avise quem mantém o projeto.
5. Rode a lista de novo. Esperado: `stream: "active"` e `code` vazio nas
   empresas retomadas. A primeira consulta pede o NSU do checkpoint, sem
   pular nem repetir nada; se a consulta em voo ficou incerta, ela confere
   antes o que a Receita respondeu.

## Captura em atenção

A captura em produção nunca para em silêncio: toda parada que não foi pedida
deixa o painel em "Captura precisa de atenção", com o motivo, e emite
`connection.attention_required` ([continuidade](../plataforma/CAPTURE.md#continuidade-da-captura-em-produção)).
`PLAN_REQUIRED` indica que falta plano atribuído com cotas finitas de
consultas de captura e de bytes, ou que a organização está só no plano Sandbox, que não inclui
Produção (#708). Um Proprietário ou Administrador contrata o plano no painel, em
Uso e plano; o administrador do deployment só atribui o Personalizado, pelo
procedimento de [consumo](../plataforma/USAGE.md#plano-e-autorização). O plano novo
rearma as capturas pausadas por esse motivo. Não desligue os
gates fiscais nem libere manualmente reservas incertas para contornar a recusa.
Cota esgotada ou plano fora da vigência voltam sozinhos com o novo período ou
o novo plano; a cota conta só o consumo de Produção, e o do sandbox não a
esgota ([ambientes](../plataforma/USAGE.md#ambientes)); falta de A1 válido
volta sozinha quando a empresa ativar um A1 próprio
([renovação do A1](#renovação-do-a1-da-empresa)). Os demais motivos
pedem **Retomar captura** depois de conferir a causa; o trecho de uma lacuna
que saiu da Receita pede a decisão da empresa
([lacuna](#lacuna-na-captura-419)). Uma captura em atenção com `SOURCE_999`
recebeu três erros não catalogados seguidos da Receita: ela já tentou de novo
duas vezes sozinha (#195). Ativa, com o mesmo código, ela ainda está tentando
e não pede nada. Retome; se parar de novo com 999, abra uma
issue com os ids. Um `SOURCE_589` tem dois casos, abaixo. A parada geral da
Freecorps não é uma parada da captura: ela só adia as consultas e não põe
nenhuma em atenção.

Uma consulta da captura ou uma recuperação pela chave que termina em
`SOURCE_RESPONSE_INVALID` guardou a resposta da Receita sem conseguir lê-la, e
a operação só registra o código. O motivo sai de
`bunx convex run captureKeyWorker:diagnose '{"operationId":"<id>"}'`, com a
chave de deploy: modo da consulta, cabeçalho do `retDistDFeInt`, a classe do
`xMotivo` (as causas do 656, por exemplo `consumo_indevido_ultnsu`, nunca o
texto), forma da resposta e as razões do leitor e do XSD, sem o conteúdo dos
envelopes. Não consulta a Receita. Depois de uma retomada, a resposta guardada
e ainda não confirmada passa para a operação da retomada: use o id dela, que o
id antigo responde `null`.

### 589: consulta além do último documento

O 589 é a Receita recusando a consulta porque o NSU pedido está acima do
maior NSU que ela tem para o CNPJ (NT 2014.002). Quase sempre ele aparece
numa consulta pontual (`consNSU`), que a captura faz para conferir uma
consulta que ficou sem resposta ou para recuperar uma lacuna
([recuperação](../plataforma/CAPTURE.md#coordenação-e-recuperação)). O e-mail
de alerta e o console já dizem qual dos dois casos é (#274):

- **Fim da fila, sem perda.** Depois de um resultado incerto, a captura pediu
  o NSU seguinte ao checkpoint, e a Receita respondeu 589 com `ultNSU` e
  `maxNSU` iguais ao checkpoint ou zerados (em produção vêm zerados) e sem
  lacuna conhecida: não havia documento a receber. O e-mail diz "Nenhum documento foi perdido" e, nos detalhes
  técnicos, "Fim da fila confirmado …: sim"; na
  [lista](#listar-as-empresas-liberadas), a linha traz `sourceEnd: true`. O
  console pede à empresa que retome depois do horário da próxima consulta
  (`nextAllowedAt`, no e-mail como "A partir de quando"). A retomada lê a fila
  com `distNSU` do mesmo checkpoint. A Freecorps não precisa agir.
- **Qualquer outro 589.** `sourceEnd: false`: lacuna conhecida
  (`recovering: true`), `maxNsu` diferente do checkpoint e de zero ou 589 numa consulta
  `distNSU`. A recusa não diz onde a sequência termina, e o console manda a
  empresa falar com o suporte. Na lista, compare `checkpoint` com
  `lastBatch.lastNsu` e `lastBatch.maxNsu`. Não retome nem edite o stream: a
  retomada mantém a recuperação, e repetir retomadas não resolve uma fronteira
  incompatível. Abra uma issue com os ids, o código e os NSUs da lista, que
  não identificam a empresa.

## Listar as empresas liberadas

1. Em Actions, rode **Fiscal capture** (`capture-fiscal.yml`) com
   `operation` em `list`, sem outras entradas. Só quem está em
   `deploy/issuance-gate.json` dispara.
2. No log do passo "Check the run, the authorized person and the inputs,
   then act", a primeira linha é o resumo do deployment (chaves, parada
   geral, número de empresas e `armed`). Depois vem uma linha por empresa que
   já teve liberação, com ids, liberação, stream, código, operação,
   certificado e supervisão; num stream em atenção, também `mode`,
   `checkpoint`, `sourceEnd` e `lastBatch`, que separam um
   [589](#589-consulta-além-do-último-documento) inofensivo de uma lacuna.
3. As liberadas são as linhas com `release: "released"`. `withdrawn` é
   desativada; `blocked`, suspensa pela emergência. A lista lê o registro de
   cada empresa: sem `FNFE_CAPTURE_FISCAL`, as liberadas continuam
   `released` aqui, e o resumo traz `captureFiscal: false`.
4. O nome de cada empresa e os 10 alertas mais recentes dela ficam só no
   recibo cifrado (`receipt.full.json.age`) do artefato
   `capture-fiscal-list-<run>-<tentativa>`. O `receipt.json` público traz
   os ids, os estados e o SHA-256 da resposta completa. O CNPJ não aparece
   no log nem nos recibos.

Se o run vier vermelho, o código está no log: `ACTOR_NOT_AUTHORIZED` é quem
disparou fora da lista; `DEPLOYMENT_NOT_SITE`, o resumo do deployment não
confirma o site. A lista recusa sem essa confirmação; nesse caso, leia direto o painel
do Convex, abaixo.

A lista não consulta a Receita nem muda captura, liberação ou registro de
cliente. A única escrita é armar a verificação periódica de uma empresa
liberada que ainda não a tenha (`armed` no resumo).

**Sem escrita nenhuma, pelo painel do Convex.** No deployment
`elated-possum-295`, em **Data**, abra a tabela `captureReleases` e filtre
`released` igual a `true`. Cada linha traz `companyId`, `organizationId`,
`minIntervalHours` e a versão. O CNPJ e o nome estão na tabela `companies`,
pelo `_id`. Só olhe: não edite linhas.

## Alertas da captura

A Freecorps recebe um alerta de cada atenção de uma captura em produção e do
que a verificação de cada empresa liberada encontra a cada 6 horas
([supervisão](../plataforma/CAPTURE.md#supervisão-e-alertas-422)). Um alerta
chega uma vez, por e-mail em `FNFE_CAPTURE_ALERT_EMAIL` (no site, a
[caixa de operação](email.md#caixas) no Ember Mail e um endereço de
plantão), e sempre como linha `capture_alert` no log do Convex do site. A
situação de todas as empresas está na [lista](#listar-as-empresas-liberadas).

O e-mail abre com o que aconteceu, nas palavras que a empresa lê no painel
para o mesmo código, e diz se algum documento corre risco, quem age, o que
fazer e a partir de quando, no horário de Brasília. O assunto traz o motivo e
o código entre parênteses. Seguem o link da seção deste runbook para o código
e o do workflow da lista e, no fim, os detalhes técnicos, sem CNPJ nem nome
da empresa.

**O que fazer com cada alerta:**

| Alerta        | O que significa                                                        | O que fazer                                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attention`   | A captura parou com o código                                           | O e-mail diz quem age; veja [captura em atenção](#captura-em-atenção), o [589](#589-consulta-além-do-último-documento) e o [656](#656-e-esperas). Fale com a empresa se for dela |
| `stalled`     | Stream ativo, mas a operação não avança: não deveria acontecer         | Investigue pela referência do stream em Operação e suporte da organização e abra uma issue com os ids; não edite o stream                                                        |
| `quiet`       | 30 ou 50 dias sem consulta respondida, inclusive com a captura pausada | Avise a empresa: aos 60 dias a Receita pode suspender a geração de NSU do CNPJ. Ela retoma no painel ou desliga a captura                                                        |
| `gap`         | Lacuna aberta perto dos 90 dias em que a Receita guarda o documento    | Confira a recuperação ([lacuna](#lacuna-na-captura-419)); o que passar dos 90 dias só volta com a decisão da empresa                                                             |
| `certificate` | A1 a 30 ou 7 dias do vencimento; `0` é vencido ou sem A1 próprio       | Avise a empresa para enviar o A1 novo; a captura volta sozinha quando um A1 próprio for ativado                                                                                  |
| `supervisor`  | A verificação da empresa falhou; ela continua agendada                 | Procure `capture_supervisor_error` no log do Convex pelo `companyId` e abra uma issue com a linha; não edite registros. Um alerta por sequência de falhas                        |

A mesma caixa recebe os alertas de operação `operation_paused` e
`operation_stalled`, de qualquer operação e não só da captura; o que fazer com
eles está em [OPERATIONS.md](../plataforma/OPERATIONS.md#varredura-e-alertas-de-operação).

O resumo da lista traz `recent`, a contagem dos alertas dos últimos 30 dias
por tipo e código. Um e-mail `failed`, que o Ember Mail recusou sem enviar,
ganha uma nova tentativa uma hora depois, uma só; um `uncertain` não é
reenviado, porque o provedor pode tê-lo aceitado. Nos dois casos o alerta
continua na lista. Sem `FNFE_CAPTURE_ALERT_EMAIL`, os alertas ficam
`unconfigured`, só no log e na lista.

**Alertas suprimidos.** Acima do teto de e-mails por hora, os alertas
seguintes ficam `suppressed`: nenhum e-mail sai para eles, nem depois, e não
há resumo. Eles ficam só no log do Convex (a linha `capture_alert` e uma
`capture_alert_delivery` com `delivery: "suppressed"`) e na lista. Quando
chegar um e-mail de alerta numa hora agitada, ou a cada evento em massa, rode
a lista: o resumo traz `suppressed`, a contagem dos últimos 30 dias, e o
recibo cifrado traz cada alerta com a entrega, entre os 10 mais recentes da
empresa.

### Testar o e-mail dos alertas

Configuração não prova entrega. Depois de gravar ou trocar
`FNFE_CAPTURE_ALERT_EMAIL`, prove que o e-mail chega sem esperar um alerta
real. Não expire certificado nem provoque consulta à Receita para gerar um.

1. Em Actions, rode **Fiscal capture** (`capture-fiscal.yml`) com
   `operation` em `alert_test`, sem outras entradas. Só quem está em
   `deploy/issuance-gate.json` dispara, e o resumo do deployment precisa
   confirmar o site.
2. No log do passo "Check the run, the authorized person and the inputs,
   then act", a linha de resumo traz `alertDestination`, `recipients`,
   `delivery` e `sentAt`. O recibo fica no artefato
   `capture-fiscal-alert_test-<run>-<tentativa>`. Nenhum dos dois mostra os
   endereços.
3. Na caixa `nfe-operacao` do Ember Mail (ou em cada caixa de `FNFE_CAPTURE_ALERT_EMAIL`), procure o assunto
   `[Freecorps Fiscal] Teste do alerta da captura: run <run>/<tentativa>` e
   anote o horário de chegada.
4. Registre na issue da mudança o run, o `sentAt`, o horário de chegada em
   cada caixa e o resultado, sem os endereços.
5. Grave o recibo e atualize a entrada `capture-alert` de
   `deploy/receipts.json`, como em [Recibos](recibos.md#registrar-um-recibo).

O run só fica verde com `delivery: "sent"`, que é o aceite do provedor. Se
vier vermelho, o recibo diz por quê:

- `alertDestination: "unconfigured"`: falta ou está malformada uma das
  variáveis da [supervisão](../plataforma/CAPTURE.md#supervisão-e-alertas-422);
  nada saiu;
- `delivery: "failed"`: o provedor recusou (4xx); confira token e remetente;
- `delivery: "uncertain"`: sem resposta legível; o provedor pode ter aceitado.
  Olhe as caixas antes de disparar de novo.

O teste não é um alerta: não aparece na lista, não conta no teto por hora e
não muda captura, liberação ou registro de cliente. No log do Convex, ele é a
linha `capture_alert_test`, com o run e o número de endereços.

## 656 e esperas

O 656 é a Receita bloqueando por uma hora a distribuição de um CNPJ por
consumo indevido. O bloqueio vale para todos os sistemas que consultam esse
CNPJ, inclusive o ERP e o contador da empresa. Quase sempre a causa é outro
sistema consultando a distribuição do mesmo CNPJ.

**Como ele aparece.** Alerta `attention` com `SOURCE_CONSUMPTION_BLOCKED`; na
[lista](#listar-as-empresas-liberadas), `stream: "attention"` com esse
código; no console, "Captura precisa de atenção" com **Retomar captura**
desabilitado até o horário; e o webhook `connection.attention_required` para
os destinos do projeto dono da captura.

O que a captura já fez sozinha: parou sem nova tentativa, guardou checkpoint,
cursor e modo como estavam
([656 e `ultNSU`](../plataforma/CAPTURE.md#coordenação-e-recuperação)),
marcou a próxima consulta para uma hora depois da resposta e contou o 656
como falha da fonte nos monitores. Por 24 h, a recuperação de lacunas usa
metade do teto (`recovery_backoff` em `captureAudit`).

**O que fazer.**

1. Espere a hora passar. Até lá, o servidor recusa a retomada com
   `SOURCE_COOLDOWN`, pelo console e pela API. Não edite `nextAllowedAt`
   para antecipar: a hora de espera depois de um 656 é regra da
   [ADR 0007](../adr/0007-captura-fiscal-no-site.md), §4, e consultar antes
   arrisca outro bloqueio para todos os sistemas do CNPJ.
2. Enquanto espera, procure o outro consumidor do CNPJ:
   - **Um alvo da #50.** Se houver um, abra-o no painel do Convex,
     **Settings → Environment Variables**, e confira
     `FNFE_CAPTURE_TRANSPORT` = `disabled`. Pergunte ao mantenedor se há
     rodada da #50 aberta para esse CNPJ. Se o transporte estiver `sefaz` ou
     houver rodada, o conflito é esse: quem tem a pasta privada da rodada
     roda `node scripts/fiscal/fiscal-proof.mjs pause C:\CAMINHO\PRIVADO`, o
     desligamento de emergência da [rodada](#rodada-fiscal-manual-da-50), e
     registra na autorização da rodada que ela quebrou a
     [regra](#dois-consumidores-do-mesmo-cnpj).
   - **Outro stream do site para o mesmo CNPJ** não existe: `STREAM_CONFLICT`
     garante um só por CNPJ no deployment.
   - **Os sistemas da empresa.** Pergunte à empresa se o ERP, o contador ou
     outro integrador consulta a distribuição de NF-e do CNPJ. A Freecorps
     não enxerga esses sistemas, e o 656 não diz quem foi.
3. Depois do horário, quem retoma é a empresa: alguém com acesso clica em
   **Retomar captura**, ou a integração chama `POST /v1/connections/nfe` com
   `resume`. Esperado: `stream: "active"` na lista e, depois da consulta
   seguinte, `lastSuccessAt` com o horário dela.
4. Se o 656 voltar logo depois da retomada, o conflito continua. A captura
   para de novo em atenção, com outro webhook e outra hora de espera. Não
   insista: combine com a empresa desligar o outro consumidor ou aumentar o
   intervalo da captura (**Alterar intervalo**, até 24 h). Se a empresa não
   resolver e o 656 se repetir, a Freecorps pode suspender a captura dela
   pela [emergência](#desligar-só-uma-empresa) até a conversa terminar.

**Streams de antes da #421**, que um 656 tinha posto em recuperação
`consNSU`, voltam sozinhos a `distNSU` a partir do checkpoint (auditoria
`blocked_cursor_cleared`). Não edite cursor nem modo.

**Esperas não são falhas.** A janela da fonte, o teto de consultas por hora
do site e a parada geral só adiam a consulta (`SOURCE_COOLDOWN`): não contam
como falha da fonte nos monitores nem esgotam a operação. O monitor de cursor
em Produção só alerta depois do intervalo mínimo da empresa mais uma hora
sem sucesso (com 24 h, a partir de 25 h).

## Renovação do A1 da empresa

A captura consulta a Receita com o A1 da própria empresa: ativo, do mesmo
CNPJ e dentro da validade. Quem renova é a empresa. A Freecorps não recebe
nem envia o A1 de cliente.

**Quando agir.** O alerta `certificate` chega a 30 e a 7 dias do vencimento.
Na [lista](#listar-as-empresas-liberadas), `certificateDays` traz os dias
que faltam no A1 ativo; `null` é empresa sem A1 ativo, e `certificateOwn:
false`, um A1 ativo de outro CNPJ. Avise a empresa no primeiro alerta.

**O que a empresa faz.** Proprietário ou Administrador envia o A1 novo na aba
**Certificado** da empresa e espera a versão nova passar a "Validado para uso
no serviço"; a anterior fica "Substituído". Se a nova ficar "Rejeitado", a
anterior continua ativa e a captura segue com ela. Não use **Desativar
versão** no A1 ativo antes de a versão nova estar validada: a empresa fica
sem A1, e a próxima consulta para em atenção.

**O que acontece com a captura.**

- **Durante o envio e a validação**, nada muda: as consultas usam o A1
  ativo.
- **Depois da validação**, a próxima consulta já usa o A1 novo, sem webhook
  nem alerta, e o checkpoint segue de onde estava.
- **Se a troca cair no meio de uma consulta já enviada**, a resposta é
  descartada como incerta, e a captura entra em atenção com `ACCESS_REVOKED`,
  webhook e alerta. Alguém com acesso clica em **Retomar captura**; a
  primeira consulta confere o que a Receita respondeu, já com o A1 novo.
  Antes do envio, a troca só atrasa a consulta, sem atenção.
- **Se o A1 venceu antes da renovação**, a captura parou em atenção com
  `CERTIFICATE_UNAVAILABLE`, e a verificação seguinte manda também o alerta
  `certificate` com `0`. Quando a versão nova é validada, a captura volta
  sozinha, sem **Retomar captura**.

**Conferir depois.** Rode a lista: `certificateDays` com a validade nova,
`certificateOwn: true` e `stream: "active"`. Se ficar `attention` com
`CERTIFICATE_UNAVAILABLE`, a empresa continua sem A1 próprio válido; com
`ACCESS_REVOKED`, retome como acima.

## Lacuna na captura (#419)

Uma captura que fica sem consultar a Receita por mais de 90 dias volta com
uma lacuna: a Receita só guarda cada registro da fila por 90 dias. A captura
busca sozinha o que ainda existe e localiza o trecho que saiu da Receita.
Então o painel mostra "Captura precisa de atenção" com "Parte do histórico
não está mais na Receita", o período sem consulta e até quantas notas ou
eventos saíram, e o webhook `connection.attention_required` sai.

- **Quem decide** é só o Proprietário da organização, no console, em
  **Aceitar a perda e continuar**, com um motivo escrito. A Freecorps não
  aceita pelo cliente
  ([ADR 0008](../adr/0008-perda-fiscal-em-captura-de-integracao.md)).
- **O que muda**: a captura volta a ler do primeiro registro que a Receita
  ainda tem. As notas e os eventos do trecho não entram em Produção, e não há
  outro caminho para trazê-los. A decisão não pode ser desfeita e fica
  registrada com o nome, a data, o intervalo e o motivo.
- Com o limite confirmado pelo 137, consultar de novo não muda nada, e o
  painel não oferece outra tentativa.
- Uma captura ativada por integração também é decidida no console, pelo
  Proprietário; a ação não existe na API (#442). Depois, a captura continua
  na integração, e os destinos dela que assinaram
  `connection.history_limited` recebem o intervalo perdido. Se a integração
  diz que não recebeu, confira em Webhooks, no projeto dela, se o destino
  assina o evento e o histórico de entregas; o reenvio manual repete o mesmo
  evento. Aceitar de novo não reenvia. Se a integração perdeu o acesso, o
  painel recusa, e ela precisa retomar a captura com uma chave válida antes.
- Sem o limite localizado (captura que entrou em atenção antes da #419), o
  painel pede **Retomar captura**; a recuperação localiza o limite e o
  painel passa a oferecer a ação.

Para acompanhar, só leitura no painel do Convex do site: o `captureStreams`
de `production` da empresa (`mode`, `checkpoint`, `recovery`) e, em
`captureAudit`, as linhas `history_limited` e `checkpoint_committed`. Não
edite cursor, modo nem `recovery`.

## Captura NFS-e

A captura NFS-e ([ADR 0018](../adr/0018-captura-nfse-no-site.md)) tem
liberação, corte e parada próprios. Nada do que está acima a liga ou desliga,
e nada daqui toca a captura de NF-e. A empresa ativa em Empresas › Captura, em
Produção. Enquanto as duas variáveis abaixo não estiverem gravadas, o cartão diz
que a captura não está disponível, e nenhuma empresa ativa.

- **Corte geral:** `FNFE_CAPTURE_NFSE_FISCAL=enabled`. Sem o valor, nenhuma
  empresa liga e as ligadas valem como desligadas. Não está gravado no site.
- **Transporte:** `FNFE_CAPTURE_NFSE_TRANSPORT=adn`. Sem o valor, nenhuma
  consulta sai, e a captura cuja vez chega entra em atenção
  (`FISCAL_TRANSPORT_DISABLED`) até alguém retomar, como no corte por variável
  da NF-e. Não está gravado no site. Qualquer valor além de `adn` e `disabled`
  é recusado na publicação.
- **Conferir:** `nfseCaptureFiscal` no resumo do deployment é `enabled` só com as
  duas variáveis, e `halted` durante a parada.
- **Salto de NSU, XML ilegível ou resposta desconhecida:** não edite o cursor.
  A resposta bruta está no último lote do stream; abra uma issue com os ids e o
  código, sem o conteúdo. Retomar antes da correção pede a mesma página e para
  de novo.
- **Uma empresa:** `nfse_emergency_withdraw` desliga e bloqueia, e
  `nfse_unblock` só tira o bloqueio, recusado
  (`NFSE_CAPTURE_RELEASE_NOT_BLOCKED`) para empresa não bloqueada. As
  entradas são as de `emergency_withdraw`.
- **Todas:** `nfse_halt` para e `nfse_resume` desfaz, recusado
  (`NFSE_CAPTURE_FISCAL_NOT_HALTED`) sem parada. Só `reason`.

## Ensaio dos workflows

O ensaio no site foi feito em 23/10/2026 e a conferência visual do console em
28/10/2026; o passo 7 está dispensado enquanto o repositório tiver só as
duas contas de `authorizedActors`
([ADR 0007](../adr/0007-captura-fiscal-no-site.md#decisões-da-424-em-26102026)).
Repita o ensaio depois de mudar os workflows,
`scripts/deploy/capture-release.mjs` ou `scripts/lib/sealed-receipt.mjs`, e
o passo 7 quando uma terceira pessoa tiver escrita no repositório. Os
workflows rodam da `main` e as funções precisam estar no site. Quem dispara
precisa estar em `deploy/issuance-gate.json`.

O site não tem empresa de ensaio que possa ser liberada, então o ensaio não
para uma captura em andamento. Esse caminho (parar uma empresa liberada com a
captura agendada, repetir, desbloquear, liberar de novo e retomar) se ensaia
num Convex local de worktree, com empresa e A1 sintéticos e a fonte
sintética; ele não substitui o do site.

**Preparação.** Numa organização de ensaio da Freecorps no site, uma
empresa sem certificado, de demonstração ou declarada com um CNPJ que nenhum
cliente use. Nenhuma empresa real entra no ensaio por empresa. Anote, pelo
console, as duas referências.

| Passo | Ação                                                                            | Evidência esperada                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Emergency withdraw com `company` = CNPJ pontuado                                | Run vermelho com `INPUT_INVALID`, antes de qualquer chamada; nada gravado                                                                                                     |
| 2     | Emergency withdraw com `company` = id                                           | Run verde; log com `companyId` da empresa de ensaio e `blocked: true`; recibo `passed`, `health: "verified"` e `sealed.state: "sealed"`; console "Suspensa pela Freecorps"    |
| 3     | No console, tentar ativar                                                       | Recusa "A Freecorps suspendeu a captura de NF-e desta empresa"                                                                                                                |
| 4     | Unblock com `company` = id e o `organization_id` de outra organização de ensaio | Run vermelho com `NOT_FOUND`; nada gravado                                                                                                                                    |
| 5     | Unblock com `company` = id e `organization_id` dela; depois, de novo            | Run verde, `blocked: false`, versão +1, console "Desativada"; o segundo vermelho com `CAPTURE_RELEASE_NOT_BLOCKED` e versão inalterada                                        |
| 6     | Parada geral e, em seguida, religar                                             | Resumo do deployment em `halted` e de volta a `enabled`; console "Parada pela Freecorps" e de volta a "Captura ativa"; nenhum stream em atenção; histórico com as duas linhas |
| 7     | Disparo por pessoa fora de `authorizedActors`, quando houver quem faça          | Run vermelho com `ACTOR_NOT_AUTHORIZED`; nada gravado                                                                                                                         |

O passo 6 atinge as empresas reais liberadas. Faça-o num momento em que
nenhuma delas tenha consulta prevista nos minutos seguintes (próxima janela
no painel da captura), avise o responsável e religue logo depois. Uma
consulta que cair durante a parada é adiada em uma hora, e a retomada pode
levar esse tempo. A emergência sem o resumo do deployment confirmar o site não é
ensaiada, porque exigiria quebrar o site; ela está coberta por
`scripts/deploy/capture-release.test.ts`.

**Onde registrar.** Em `docs/v1.0/evidence/424/AAAA-MM-DD/README.md`, por
passo: URL do run, tentativa, SHA, quem disparou, horário, código ou
resultado e versão, mais o nome do artefato e o `sealed.sha256` do
`receipt.json`. Não copie o
CNPJ nem o nome de empresa de cliente. Ao final, apague ou bloqueie as
empresas de ensaio e registre o estado deixado.

## Dois consumidores do mesmo CNPJ

Um alvo dedicado da [#50](#rodada-fiscal-manual-da-50) e o site são
deployments diferentes. `STREAM_CONFLICT` garante um único stream por CNPJ só
dentro de um deployment, então nada impede os dois de consultarem o mesmo
CNPJ e somarem consultas até um 656, que bloqueia a distribuição para todos.
O mesmo vale para um deployment restaurado de backup; por isso ele sobe sem
as variáveis da captura ([restauração](backup.md#recuperação-após-perda-do-host)).

**Regra.** O alvo da #50 não consulta um CNPJ enquanto ele estiver liberado
no site. Antes de uma rodada da #50, confira no painel do Convex do site, só
para leitura, que nenhuma empresa daquele CNPJ (`companies`, campo `cnpj`, em
qualquer organização) tem `released: true` em `captureReleases`. Se tiver, a
rodada não acontece até a empresa desativar ou a Freecorps usar a
emergência, e a primeira consulta da rodada espera a janela de uma hora da
fonte desde a última consulta do site. Registre a conferência na
autorização da rodada.

Uma trava automática exigiria que o runner da #50 lesse o banco do site, com
a deploy key do site, e misturaria os dois alvos que a #50 mantém
separados. Por isso ela não existe; a regra acima é a proteção.

## Rodada fiscal manual da #50

A prova fiscal da #50 roda `scripts/fiscal/fiscal-proof.mjs` à mão, num
deployment `dev` dedicado, fora do site e do CI; as travas do runner estão em
[CAPTURE.md](../plataforma/CAPTURE.md#execução-fiscal-manual-da-50). Em
produção, só lê a distribuição: emissão, cancelamento e manifestação não são
autorizados por este roteiro.

1. **Autorização.** O mantenedor registra, em local restrito, quem autoriza,
   quando e a referência do registro; a empresa e o CNPJ; o serviço
   `nfe-distribution`; o ambiente fiscal, `homologation` ou `production`; o
   SHA aprovado, um commit com CI verde (em produção, com a liberação de
   produção da prova); o deployment dedicado; a janela de até três horas; e o
   orçamento de uma ou duas consultas.
2. **Concorrência na fonte.** Antes da janela, confirmar com a empresa que
   nenhum outro software (ERP, contador, outro integrador) consulta a
   distribuição do mesmo CNPJ no ambiente, ou registrar que o risco foi
   aceito. Um CNPJ liberado no site não entra na rodada
   ([regra](#dois-consumidores-do-mesmo-cnpj)). Conferir também se a NT e o
   pacote de schemas fixados em
   [CAPTURE.md](../plataforma/CAPTURE.md#fonte-e-cobertura) continuam vigentes.
3. **Em produção**, registrar também, em custódia restrita, pelo menos uma
   NF-e 55 autorizada nos últimos 90 dias com o CNPJ como destinatário ou em
   `autXML`, conferida pela chave na consulta pública do portal, sem chamar a
   distribuição; a janela precisa começar antes de essa nota sair dos 90
   dias. O A1 precisa valer além da janela.
4. **Deployment dedicado.** Criar um deployment `dev` novo, com a referência
   `dev/issue-50-fiscal-proof` e um sufixo da rodada (por exemplo
   `dev/issue-50-fiscal-proof-20261020`), e uma deploy key só para ele. Não
   reaproveitar alvo anterior: a marca do ambiente fiscal não muda depois da
   primeira publicação.
5. **Pasta privada** fora de qualquer checkout, com acesso só do usuário
   Windows do operador:
   - `deployment.env` com `CONVEX_DEPLOY_KEY=dev:NOME|...`;
   - o PFX/P12 recebido da empresa, conferido por hash com o original;
   - `password.dpapi`, gerado na própria pasta, sem a senha passar pelo
     histórico do shell:
     `Read-Host -AsSecureString | ConvertFrom-SecureString | Set-Content -NoNewline -Encoding ascii password.dpapi`;
   - `plan.json`, sem valores padrão (`approvedAt`, `startsAt` e `expiresAt`
     em milissegundos UTC; `maxRequests` 2 numa rodada de produção):

   ```json
   {
     "approvedSha": "SHA_COMPLETO_DE_40_CARACTERES",
     "target": {
       "name": "NOME-DO-DEPLOYMENT-123",
       "type": "dev",
       "reference": "dev/issue-50-fiscal-proof"
     },
     "service": "nfe-distribution",
     "fiscalEnvironment": "homologation",
     "authorization": {
       "approvedBy": "RESPONSAVEL",
       "approvedAt": 0,
       "reference": "REGISTRO_RESTRITO"
     },
     "company": { "cnpj": "CNPJ_COM_14_DIGITOS", "name": "RAZAO_SOCIAL", "address": {} },
     "pfxFile": "certificado.pfx",
     "startsAt": 0,
     "expiresAt": 0,
     "maxRequests": 1
   }
   ```

6. **Checkout no SHA aprovado**, limpo, com `git switch --detach SHA` e
   `vp install --frozen-lockfile`. Um processo interrompido deixa `run.lock`
   na pasta privada; removê-lo só depois de `inspect`.
7. **Execução**, nesta ordem, com o caminho absoluto da pasta privada:

   ```powershell
   bun scripts/fiscal/fiscal-proof.mjs validate-local C:\CAMINHO\PRIVADO
   node scripts/fiscal/fiscal-proof.mjs publish C:\CAMINHO\PRIVADO
   node scripts/fiscal/fiscal-proof.mjs provision C:\CAMINHO\PRIVADO
   node scripts/fiscal/fiscal-proof.mjs step C:\CAMINHO\PRIVADO
   node scripts/fiscal/fiscal-proof.mjs inspect C:\CAMINHO\PRIVADO
   node scripts/fiscal/fiscal-proof.mjs receipt C:\CAMINHO\PRIVADO
   node scripts/fiscal/fiscal-proof.mjs stop C:\CAMINHO\PRIVADO
   ```

   - Num alvo com ambiente de produto `production`, depois de `provision` e
     antes de `step`, atribuir à organização um plano vigente com cotas
     finitas de capturas e bytes (`usage:assignPlan`), que comporte as
     consultas autorizadas; o runner não concede plano.
   - Cada `step` faz no máximo uma consulta e desliga o transporte ao
     terminar. A segunda consulta exige novo `step`, janela da fonte vencida
     e orçamento restante; rodar `inspect` e guardar o recibo antes dela.
   - Se vier 656, 589 ou resultado incerto, parar com `stop`. Não gastar a
     segunda consulta para contornar o problema, não editar NSU nem
     antecipar a janela.
   - `pause` desliga o transporte e pausa o stream a qualquer momento, mesmo
     com outro SHA publicado; é o desligamento de emergência.

8. **Recibo sanitizado.** `receipt` grava `public-receipt.json` na pasta
   privada, sem CNPJ, razão social, IDs, XML nem segredo. O operador revisa
   o arquivo, guarda-o com os recibos da #50 pela regra de
   [evidência restrita](../v1.0/EVIDENCE-STORAGE.md#evidência-restrita) e
   escreve o README da rodada com o que foi e o que não foi comprovado,
   inclusive se cada envelope é resumo, evento ou XML completo. Sem
   `source.status`, não houve resposta fiscal persistida.
9. **Desligamento e revogação.** `stop` desliga o transporte, pausa a captura e
   revoga o certificado. Gerar `receipt` de novo depois de `stop` registra o
   desligamento efetivo. Em seguida, revogar a deploy key no painel,
   confirmar que o servidor a rejeita e registrar o horário no README.
10. **Dados.** Apagar da pasta privada o PFX e `password.dpapi` depois do
    `stop`; o original fica com a empresa. Manter em acesso restrito
    `plan.json`, `run-state.json`, `local-validation.json`, os recibos
    privados e, se a auditoria exigir, o snapshot exportado do deployment com
    seu SHA-256. Os envelopes são documentos fiscais reais: XML fiscal e
    snapshot nunca entram no Git nem no CI. Apagar o deployment depende de
    decisão do mantenedor, registrada no README da rodada.
