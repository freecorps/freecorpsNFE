# Organizações, membros e convites

Organização é o espaço que reúne uma equipe e seus dados privados. Membership
é o vínculo de uma identidade verificada com esse espaço, incluindo o papel
e o estado do acesso. Convite é uma concessão proposta a um e-mail; só o aceite
pela identidade verificada correspondente cria ou reativa o membership.
Uma conta pode participar de várias organizações com papéis diferentes.

A sessão Better Auth é renovada enquanto a pessoa a usa, sem passar de um teto
desde o login (`SESSION_MAX_AGE`); depois disso, pede login de novo. Logout,
revogação e recuperação de senha invalidam a sessão no servidor. Sessões já
vencidas exigem novo login; uma mudança de prazo não as reativa.

As ações que deixam acesso ou confiança depois do fim da sessão, e as duas que
encerram a organização ou a conta sem volta, exigem um login por senha recente
(`requireRecentLogin`, em `platform/convex/lib/organizationAccess.ts`):

- ativar a emissão real, a captura de NF-e ou a captura NFS-e;
- criar ou rotacionar uma chave de API e enviar um certificado A1;
- pedir e confirmar a troca do e-mail da conta;
- convidar proprietário ou administrador e promover alguém a esses papéis;
- salvar o segredo de assinatura de uma conexão Stripe;
- cadastrar um destino de webhook pelo Painel, trocar o endereço dele ou
  rotacionar o segredo, também com a organização no arquivo econômico;
- encerrar a organização e excluir a própria conta. Decisão de 24/12/2026
  (#1149): o que se digita para confirmar está na tela de quem tem só a sessão,
  e nenhuma das duas se desfaz pelo console. O encerramento pela Freecorps não
  passa por login.

Retirar acesso nunca pede: desativar, revogar, remover e rebaixar seguem
imediatos.
Uma chave de API não tem login e cadastra destinos de webhook e rotaciona o
segredo deles só com o escopo dela. A renovação da sessão não conta como login. Sem isso, o servidor recusa com `RECENT_LOGIN_REQUIRED`, depois da
checagem de papel, e não grava nada; o console pede a senha, entra de novo e
repete a ação uma vez (`apps/console/src/session/recent-login.tsx`). A sessão
aberta só dá lugar à nova quando o login termina: desistir no meio a mantém.

A verificação em duas etapas é opcional para cada pessoa, em "Minha conta":
um aplicativo autenticador (TOTP, plugin `twoFactor` do Better Auth) e códigos
de recuperação de uso único, guardados cifrados. Ativar, desativar e gerar
novos códigos pedem a senha; a ativação só termina quando o primeiro código do
aplicativo confere. Com ela ativa, `/sign-in/email` não abre sessão: responde
`twoFactorRedirect` e o console pede o código, inclusive no diálogo de login
recente. Código por e-mail não é segundo fator aqui: o servidor recusa
`/two-factor/send-otp`, `/two-factor/verify-otp` e a ativação com
`method: "otp"` (`TWO_FACTOR_METHOD_UNAVAILABLE`). Quem perde o aplicativo e
os códigos de recuperação não recupera a conta sozinho pelo e-mail: a
recuperação de senha não desliga o segundo fator.

Ativar encerra as outras sessões da conta, abertas só com a senha. Quem já usa
as duas etapas e desconfia de um acesso encerra as outras ao desativar e ativar
de novo, ou todas pela recuperação de senha. Cada código do aplicativo abre uma
sessão só (`TOTP_CODE_USED`), e o servidor recusa `trustDevice`
(`TRUSTED_DEVICE_UNAVAILABLE`): o console não lista dispositivos confiáveis, e
ninguém teria como revogar um.

### Limites de login

As tentativas de senha contam por conta e faixa de endereço (/64 no IPv6) e
por conta inteira, os dois em janelas de 15 minutos (`lib/authRequest.ts`). O
teto da conta segura a tentativa espalhada por muitas faixas, mas quem a
espalha de propósito o esgota e travaria o titular. Por isso, com o teto
esgotado, ainda entra a faixa de onde a conta já teve acesso nos registros de
[RETENTION.md](RETENTION.md), dentro do limite da própria faixa (#1048). Faixa
desconhecida continua recusada, mesmo com a senha certa: aceitá-la diria ao
atacante que acertou. O titular numa rede nova sai do bloqueio recuperando a
senha por e-mail, o que registra a faixa, ou esperando a janela.

A senha só muda pela recuperação por e-mail, aberta também em "Minha conta", que
encerra as sessões:
`/change-password`, que por padrão manteria as outras, e `/verify-password`
ficam desligadas. As rotas da verificação em duas etapas que pedem a senha têm
só o limite por endereço, sem teto por conta: exigem uma sessão viva e uma
senha de 16 caracteres ou mais, e um teto, da conta ou da faixa, deixaria quem
tomou uma sessão impedir o titular de mudar a própria verificação. Cada rota de
autenticação tem uma grafia só; caminho com barra final ou repetida, maiúscula
ou caractere codificado recebe 404 antes de qualquer limite (`authRoute`).

## Papéis

O que cada papel faz está em `canManageRole` (`@freecorps/contracts`) e nos
helpers de `platform/convex/lib/organizationAccess.ts`, provados por
`platform/convex/access.test.ts` e `platform/convex/organizations.test.ts`. As
regras que não se veem num único lugar do código:

- owner e admin veem membros, convites e atividade e gerem developer, operator
  e viewer; só o owner gere admin e owner, encerra a organização e aceita os
  termos de uso;
- ninguém remove ou rebaixa o último owner nem amplia o próprio papel;
- owner e admin mantêm ativa a organização no aviso de encerramento e exportam
  durante o encerramento.

Criar uma organização exige conta verificada e concede owner ao criador; o
papel em outra organização não interfere. Com uma versão dos
[termos de uso](#termos-de-uso) em vigor, o criador também os aceita no mesmo
formulário. Os papéis operator/viewer de `validationAccess` só autorizam o
console de validação. A navegação do protótipo usa os mesmos cinco nomes, mas
continua sintética e não concede acesso a nenhuma organização persistida.

Projetos, empresas, documentos, chaves e integrações seguem os contratos
próprios, como [COMPANIES.md](COMPANIES.md) e [PROJECTS.md](PROJECTS.md). Os
flags de capacidade compartilhados representam o limite do papel; não
substituem concessões por projeto/empresa. Developer não recebe permissão
fiscal adicional. A simulação de importação e captura usa operator, em
conformidade com a
[referência do backend](arquitetura-backend.md#identidade-autorização-e-ambiente).

## Autorização e concorrência

Toda query/mutation pública resolve a identidade e a sessão pelo componente
Better Auth, exige e-mail verificado e consulta o membership ativo. Slug,
organizationId, membershipId, invitationId e papel enviados pelo cliente
nunca substituem essas verificações. Alvos de edição precisam pertencer à
mesma organização autorizada. As listas de memberships, membros, convites e
atividade são paginadas com índices. O nome da organização pode se repetir;
onde o console lista organizações, o endereço (slug, único) aparece junto do
nome para distingui-las.

`ownerCount` e `memberCount` são atualizados na mesma transação que cria,
aceita, remove ou altera um vínculo. O documento da organização participa
da concorrência otimista do Convex: duas remoções/rebaixamentos não podem
reduzir o número de proprietários a zero. Edições de membership exigem a
versão observada, recusando formulários antigos com `MEMBERSHIP_CHANGED`.

Todas as alterações de concessão/remoção e os estados de convite escrevem
`organizationAudit` na transação correspondente. O registro conserva ator,
alvo, ação, papéis anteriores/posteriores quando aplicáveis e horário do
servidor. Nenhum código de convite aparece na auditoria ou nos DTOs de lista.

A atividade da organização e o histórico da empresa dizem quem fez e quem foi
afetado (`lib/organizationPeople.ts`, #1362). Só owner e admin os leem, os mesmos
que veem as listas de membros e de convites, e o nome vem apenas do membership
ou do convite daquela organização; uma referência a outra organização aparece
como sem registro. Quem saiu aparece com o nome e sem o e-mail: a troca de
e-mail da conta reescreve também os memberships removidos, e o endereço adotado
depois da saída não é da organização. O nome é o atual da conta, porque a
[correção](RIGHTS.md#correção) alcança também essas cópias (prova:
`platform/convex/lib/organizationPeople.test.ts` › "nomeia as pessoas da própria
organização, e quem saiu fica sem o e-mail").

## Ciclo do convite

O código do convite só chega à pessoa por e-mail: sem e-mail de contas
(`accountPolicy`), `account.capabilities.invitationEmail` é `false` e o console
não oferece o envio nem "Aceitar convite".

- **Código.** Uma action gera bytes aleatórios e envia apenas o SHA-256 para
  uma mutation interna, que revalida o gestor e reserva `sending`. Existe no
  máximo um convite válido pendente ou em envio por organização e e-mail.
- **Vaga.** O envio recusa quando o plano não comporta mais um membro, com o
  mesmo helper do aceite (`requireEntitySlot`), para o gestor saber na hora.
  Pelo mesmo helper, também recusa sem plano ou com o plano fora da vigência,
  quando o aceite seria recusado. O
  convite não reserva vaga: dois podem disputar a última, e quem decide é o
  aceite. Recusado ali por falta de vaga, o convite continua pendente e pode ser
  confirmado depois, dentro do prazo (prova:
  `platform/convex/organizations.test.ts` › "sending holds no slot: the
  acceptance decides, and a pending invitation answers first").
- **Entrega.** Uma mutation confirma `pending` apenas após o aceite do
  destinatário pelo provedor, ou pelo coletor local. Resposta ambígua ou falha
  deixa `delivery-failed`, sem autorização de aceite. Não há retry automático,
  cron, webhook ou envio na renderização da página. Se o processo parar em
  `sending`, uma nova ação explícita substitui essa reserva depois de um
  minuto, e o código anterior passa a revogado.
- **Validade.** Nada muda o convite quando o prazo passa: o estado gravado
  continua `pending`, e o aceite e o novo envio comparam o prazo na hora. A
  consulta da lista não lê o relógio, então é o console que mostra "Expirado" e
  troca "Revogar" por "Convidar de novo", que só preenche o formulário de envio.
- **Link.** O link é `/accept-invitation#code=…`. O código vai no fragmento,
  que o navegador não envia a nenhum servidor nem no Referer; o console o lê
  para a memória e o tira do endereço (um `?code=` de link antigo também é
  aceito e removido). O código é de uso único e não é registrado em log, URL,
  `localStorage` ou `sessionStorage`.
- **Aceite.** A mutation de consumo revalida identidade, e-mail normalizado,
  prazo, estado pendente, concessão do emissor e ausência de encerramento da
  organização. O aceite, a criação ou reativação do membership e as concessões
  das empresas ocorrem juntos. Uma segunda tentativa não consome novamente, e
  convite nunca sobrescreve membro ativo.

Remoção ou alteração do papel do emissor invalida seus convites ainda abertos
pela versão do membership. Remover um destinatário revoga também os convites
pendentes para seu e-mail; só um novo convite pode restabelecer o acesso.
Revogação durante o envio impede que a confirmação tardia o reative. Criação de
organização, envio e aceite de convites têm limites por identidade, emissor e
destinatário; não há limite de organizações silenciosamente aplicado às
listas.

O destinatário tem ainda um teto por dia UTC, somando todas as organizações
(#1267). Ele conta envios, não convites abertos: revogar ou falhar na entrega
não devolve nada. Passado o teto, o envio recusa com `INVITATION_DAILY_LIMIT`,
sem dizer quem gastou o dia. O teto é separado do e-mail de conta, para que
convites de estranhos não impeçam a pessoa de recuperar a senha. O preço é que
alguém pode gastar o dia de um endereço e adiar um convite legítimo até a
virada.

A gestão de organizações não amplia a allowlist nem habilita envio externo em
dev. No ambiente local, `developmentMail` conserva o código por pouco tempo,
acessível apenas pela função interna e credencial do operador;
`bun run worktree mail` mostra também o link do convite. O adapter não
registra payload, código, credenciais ou resposta do provedor.

## Empresas no convite

Owner e admin acessam todas as empresas da organização pelo papel; o convite
para eles não leva empresas. Developer, operator e viewer só acessam empresas
com concessão (veja [COMPANIES.md](COMPANIES.md#permissões)); para eles o
gestor marca as empresas no convite. O convite guarda só a intenção, em
`companyIds`; nada é concedido antes do aceite. A busca de empresas do
formulário é a query `companies.search`, só para owner e admin.

No envio, `invitations.send` recusa empresa removida ou de outra organização
com `COMPANY_UNAVAILABLE`, sem distinguir os dois casos, e lista para owner ou
admin, ou acima do limite, com `INVALID_INVITATION_COMPANIES`.

No aceite, a mesma transação que cria o membership revalida tudo antes de
conceder:

- **Autoridade do emissor.** Conta a autoridade de quem enviou o convite. O
  aceite já exige o emissor ativo, na mesma versão do membership e ainda
  capaz de conceder o papel; owner e admin gerem todas as empresas, então não
  há autoridade parcial a conferir por empresa. Se o emissor perdeu o papel
  ou saiu, o convite inteiro fica indisponível (`INVITATION_UNAVAILABLE`), sem
  membership e sem concessão. A auditoria de cada concessão
  (`company.granted`) registra o emissor como ator.
- **Papel do convite.** O papel não muda depois do envio. Um papel com acesso
  a todas as empresas responde `companyAccess: "all"` e não grava concessão.
- **Empresa.** Cada empresa precisa ainda existir e pertencer à organização.
  As removidas desde o envio saem em `dropped` com
  `reason: "company-unavailable"`; as demais saem em `granted` com o nome.

As concessões entram na geração atual do membership (`companyAccessEpoch`):
quem foi removido e volta por convite recebe só as empresas do convite novo,
nunca as concessões anteriores. Um segundo aceite do mesmo código responde
`INVITATION_UNAVAILABLE`, e uma concessão já ativa não é reescrita, então
repetir não duplica nem amplia acesso.

Reenviar é enviar outro convite: enquanto o anterior está pendente, o envio
recusa com `INVITATION_PENDING`; depois de revogado, expirado ou com envio não
confirmado, o convite novo leva só as empresas escolhidas nele, sem herdar nem
somar as do anterior. Convite sem empresas continua válido: a pessoa entra sem
ver empresas, a tela do aceite avisa que o acesso depende de uma concessão, e
um gestor a concede em cada empresa.

## Encerramento

Em **Configurações**, o owner encerra a organização digitando
o endereço dela, com [login recente](#organizações-membros-e-convites). A
mutation `organizationClosure.close` confere o papel e a confirmação
(`CONFIRMATION_MISMATCH`), recusa enquanto houver plano anual em
vigor ou agendado (`ANNUAL_TERM_ACTIVE`; o anual termina pelo suporte,
[BILLING.md](BILLING.md#plano-anual)) e registra
`organization.closure-requested`. Um
[pagamento retido](BILLING.md#pagamento-retido-e-encerramento) não segura o
pedido, mas avisa o operador. Daí em diante, toda função da organização
responde `ORGANIZATION_CLOSED`, exceto o contexto e a exportação da
organização, com o seletor de ambiente que escolhe o que exportar
(`deployment.environments`, até o fim da janela). A casca do console não pede
outra função da organização encerrada. Sem owner que consiga entrar, a
Freecorps encerra pela função interna `organizationClosure.closeByOperator`,
recusada para organização com plano não encerrado que não seja `free`, recibo
ou pedido de plano aguardando pagamento, liberação, conexão Stripe ou dado
fiscal de produção, e que espera a [conferência dos
pagamentos](BILLING.md#pagamento-sem-leitura-e-encerramento) e a solução de um [pagamento retido](BILLING.md#pagamento-retido-e-encerramento)
([checagens](RETENTION.md#encerramento-implementado-d01)). A
Freecorps também encerra a organização que só teve Sandbox e ficou parada
([organização só com Sandbox](#organização-só-com-sandbox)), e a que deixou de
pagar o plano ([inadimplência](#inadimplência)).

A exportação fica disponível por 30 dias. Os membros continuam até o expurgo e,
nesse intervalo, [não excluem a própria conta](RIGHTS.md#exclusão-de-conta). Depois, cadastro, membros,
convites, certificados, chaves, integrações e a própria organização são
excluídos. Desde a vigência dos termos de uso 1.5 (08/01/2027), os documentos
fiscais saem logo depois, sem a guarda D01; ficam só os registros comerciais e
de cobrança, a classe `decision`, os registros de acesso e os pedidos de
titulares ([sem guarda](RETENTION.md#encerramento-sem-guarda-adr-0014), #499).
O console diz qual das regras vale antes e depois do pedido. No encerramento
pedido antes dessa data (D01), documentos fiscais, operações e registros de
cobrança continuam guardados até 31/12 do quinto ano seguinte ao
encerramento, salvo retenção legal, até o
[expurgo dos encerrados sob D01](RETENTION.md#expurgo-dos-encerrados-sob-d01).
Uma organização que nunca teve dados de Produção perde os dados fiscais logo
depois do expurgo
([organização sem Produção](RETENTION.md#organização-sem-produção-decidido-em-27102026)),
e a encerrada por inadimplência ou pelo Gratuito parado não tem janela nova:
o expurgo e a remoção dos dados fiscais começam no encerramento. Classes,
prazos, recuperação após restore e prova estão em
[Retenção](RETENTION.md#encerramento-implementado-d01). Não há reabertura pelo
console.

## Gratuito parado

O nome é o da #498: o plano que então era gratuito virou o Sandbox na #708, e a
regra vale para a organização sem plano pago (`free_idle`) com dados de
Produção. Uma organização assim, com 12 meses sem atividade, recebe aviso e tem
60 dias para exportar. Sem atividade nesse prazo, a Freecorps a encerra e apaga
os dados, sem nova janela e sem a guarda D01
([ADR 0014, §§3-4](../adr/0014-guarda-so-com-a-conta-ativa.md#3-gratuito-parado);
termos de uso 1.5, seção 9). Conta como atividade o mesmo que no aviso da
organização só com Sandbox: mudança na organização ou no plano, consumo em
`usageEvents`, eventos de `capacityEvents` (inclusive leituras REST, downloads
e a própria exportação) e a leitura de documentos ou emissões no console
(`archiveNotice.markFiscalRead`). Login isolado não conta.

O aviso usa a tabela e as funções do aviso da organização só com Sandbox
(`sandboxClosureNotices`, com `kind: "free_idle"`) e só é criado pela
Freecorps, pelo
[operador](../operacao/arquivo-economico.md#gratuito-parado), atrás de
`FNFE_COLD_ARCHIVE`, desligado no hospedado, e só a partir de 08/01/2027,
quando os termos 1.5 valem para todas as organizações
(`FREE_IDLE_NOT_IN_EFFECT` antes disso). Um e-mail único vai aos owners e
admins ativos. Não recebe aviso a organização com plano pago em vigor, pedido
de plano aguardando pagamento, assinatura de cartão renovando ou plano pago
vencido, que segue a inadimplência
([ADR 0014, §2](../adr/0014-guarda-so-com-a-conta-ativa.md#2-inadimplência-bloqueio-no-vencimento-e-70-dias-para-exportar));
a que só tem Sandbox segue a [seção dela](#organização-só-com-sandbox).

- **Console.** O aviso pendente chega com o contexto da organização
  (`organizations.context`, campo `idleClosure`), com o `kind`, e aparece em
  todas as páginas da organização, dizendo que os documentos fiscais são
  apagados sem novo prazo, que a guarda exigida em lei é do emitente e do
  destinatário e que a conta de cada pessoa continua.
- **Durante os 60 dias.** A organização segue aberta e usa tudo, inclusive a
  exportação. Qualquer atividade, "Manter ativa" (`sandboxClosure.keepActive`)
  ou um plano pago faz o encerramento cancelar o aviso, e os 12 meses
  recomeçam.
- **Encerramento.** Passado `closeAt`, o operador chama
  `sandboxClosure:close`, que confere de novo, na mesma transação, o plano, a
  Produção, o encerramento e a atividade desde o aviso. Se algo mudou, o aviso
  termina `cancelled`. Com um [pagamento sem leitura no Stripe](BILLING.md#pagamento-sem-leitura-e-encerramento)
  ou um [pagamento retido](BILLING.md#pagamento-retido-e-encerramento),
  responde `waiting`, e o operador repete, depois de resolver o pagamento. Senão, abre o encerramento com `requestedBy`
  `freecorps:free-inactive` e `withoutGuard`: o expurgo começa na hora e os
  documentos fiscais saem logo depois, pelo
  [encerramento sem guarda](RETENTION.md#encerramento-sem-guarda-adr-0014).

Nenhuma organização aberta vai mais para a custódia fria da ADR 0009:
`coldArchive:notice` recusa organização aberta com
`ARCHIVE_OPEN_ORGANIZATION`, e `coldArchive:freeze` recusa um run antigo de
organização aberta.

## Organização arquivada

Não é a [empresa arquivada](COMPANIES.md#arquivar-e-reativar), que um gestor
arquiva e reativa no painel, com o histórico sempre legível.

Desde a ADR 0014, nenhuma organização aberta chega a esses estados: a seção
descreve o que o código ainda faz com um run aberto criado antes, o que não
aconteceu no hospedado, onde `FNFE_COLD_ARCHIVE` nunca foi ligado. A
organização encerrada sob o D01 continua podendo ir ao arquivo.

Do congelamento ao fim da reidratação (run em `frozen`, `sealed`,
`verified`, `deleting`, `archived` ou `restoring`), a organização continua
aberta, mas os dados fiscais e as admissões ficam fora de alcance
([ADR 0009, §§2-3](../adr/0009-custodia-fria-de-organizacoes-abertas.md#2-a-organização-continua-aberta)).
Continua permitido, em qualquer desses estados, pelo console:

- revogar chave de API, certificado e conexão Stripe: a revogação de uma
  credencial vazada nunca é bloqueada pelo arquivo;
- revogar o acesso de um projeto a uma empresa, retirar a liberação da
  captura, desligar um endpoint de webhook e rotacionar seu segredo;
- remover membro e cancelar convite;
- pedir o encerramento (owner). O pedido é aceito; o expurgo espera, e confere
  de novo periodicamente, enquanto o run estiver em `deleting` ou `restoring`;
- ler o que não é fiscal, inclusive o estado do arquivo
  (`archiveNotice.status` e o campo `custody` de `organizations.context`);
- contratar, renovar ou mudar de plano só em `archived`: do congelamento à
  remoção e durante a reidratação, a troca recebe `ORGANIZATION_ARCHIVING`.
  Um plano novo numa organização arquivada não retoma a captura.

Toda outra escrita e toda leitura fiscal recebem `ORGANIZATION_ARCHIVED`. A
reativação e a exportação assistida são pedidas ao suporte; o console não tem
esses botões e mostra o estado do arquivo sem sugerir retomada imediata.

**Reativação.** O operador reidrata a organização aberta arquivada com o
histórico inteiro e IDs novos
([arquivo econômico](../operacao/arquivo-economico.md#reidratação-com-ids-novos)).
Plano pago precisa estar ativo, e o estoque, caber no plano atual. Cada
registro fiscal guarda o primeiro ID e a primeira criação (`originId`,
`originCreationTime`), e o mapa de IDs liga o ID anterior ao novo. As rotas
REST aceitam o ID anterior, de qualquer ciclo, e respondem o recurso atual,
com o `id` novo e o primeiro ID em `originalId`
([SDK](../v1.0/SDK.md#ids-depois-da-reativação)). Um ID anterior de outra
organização nunca resolve e recebe `NOT_FOUND`. A reidratação não entrega de
novo eventos de webhook nem conta consumo mensal; o estoque volta a contar.

## Organização só com Sandbox

Uma organização aberta que nunca teve dados de Produção, pelo critério de
`sandboxOnly` do encerramento, em que uma nota recebida, inclusive a recusada
na importação, conta como Produção quando o próprio XML não declara
homologação (#108), não vai para o arquivo: a Freecorps a encerra
(ADR 0009, decisão 2 de 29/10/2026). Depois de 90 dias sem atividade, com a
mesma atividade do [Gratuito parado](#gratuito-parado) e em qualquer plano ou
sem plano, a Freecorps cria um aviso de 30 dias em `sandboxClosureNotices`,
pelo [operador](../operacao/arquivo-economico.md#encerramento-de-organização-só-com-sandbox),
com um e-mail único aos owners e admins ativos, pelo canal de e-mail de
contas. Uma organização com plano pago em vigor, pedido de
plano aguardando pagamento ou assinatura de cartão renovando não recebe aviso.

- **Console.** O aviso chega no campo `idleClosure` de
  `organizations.context` (#621); `sandboxClosure.status` fica para as abas
  abertas antes e recusa com `ORGANIZATION_CLOSED` depois do encerramento. O
  console mostra, em todas as páginas da organização, a data do encerramento,
  que ela não tem documento com validade fiscal, que os dados são apagados
  depois do encerramento e que a conta de cada pessoa continua.
- **Manter ativa.** Owner ou admin escolhe "Manter ativa" no aviso
  (`sandboxClosure.keepActive`, com o `noticeId` visto). O aviso termina
  (`kept_active`), a organização registra atividade e
  `organization.kept-active`, e os 90 dias recomeçam. Outros papéis recebem
  `ACCESS_DENIED`; outro `noticeId`, `SANDBOX_CLOSURE_NOTICE_NOT_FOUND`.
  Repetir depois de encerrado não faz nada.
- **Encerramento.** Passado `closeAt`, o operador chama
  `sandboxClosure:close`, que confere de novo, na mesma transação, que a
  organização só tem Sandbox, não tem plano pago em vigor nem encerramento e
  não teve atividade desde o aviso. Se algo mudou, o aviso termina
  `cancelled` e nada é encerrado. Com um [pagamento sem leitura no Stripe](BILLING.md#pagamento-sem-leitura-e-encerramento)
  ou um [pagamento retido](BILLING.md#pagamento-retido-e-encerramento),
  responde `waiting`, e o operador repete, depois de resolver o pagamento. Senão, abre o mesmo encerramento do owner
  (`requestedBy` `freecorps:sandbox-inactive`, `organization.closure-requested`
  com o ator `operator:freecorps`), com os 30 dias de exportação e o
  [expurgo antecipado do Sandbox](RETENTION.md#organização-sem-produção-decidido-em-27102026).

## Inadimplência

Um plano pago do catálogo cuja renovação não é paga deixa a organização
inadimplente
([ADR 0014, §2](../adr/0014-guarda-so-com-a-conta-ativa.md#2-inadimplência-bloqueio-no-vencimento-e-70-dias-para-exportar);
termos de uso 1.5, seção 5A). Não há carência:

- **Vencimento.** Entradas e operações novas recebem `PLAN_INACTIVE` no fim do
  período pago; leitura, download e exportação continuam. A tarefa agendada no
  fim do plano (`plans:refreshExpiry`) agenda `delinquency:open` algumas horas
  depois, porque o Stripe cobra a renovação cerca de uma hora após o fim do
  período. Se o plano daquela versão continua vencido e a assinatura de cartão
  ainda estava para renovar, abre uma linha em `delinquencies`, com `dueAt` (o
  fim do plano) e `closeAt` (70 dias depois, nunca antes de 08/01/2027).
  Cancelar, "Não renovar" ou rescindir não abrem a linha: cancelar o plano
  não encerra a organização (termos 1.5, seção 5A), que fica sem plano em
  vigor. A rescisão vale mesmo com a assinatura ainda ativa no Stripe, à espera
  do cancelamento (#1375; prova: `platform/convex/delinquency.test.ts` ›
  "desistiu em 7 dias e o Stripe falhou em todas as repetições: nada abre, a
  equipe é avisada e a organização fica"). Ela vale para o plano que terminou
  nela: outro, contratado depois e não pago, abre a linha. Plano Sandbox,
  personalizado, atribuído sem tier ou coberto por um termo anual pago também
  não abrem.
- **Avisos.** Na abertura, e de novo perto de `closeAt`, sai um e-mail a cada
  owner e admin ativo: o vencimento, a data do fim, o que é apagado, que a
  guarda dos XML é obrigação do cliente e o caminho de volta. Cada e-mail sai
  uma vez (`dueMail` e `reminderMail`).
- **Recuperação.** Até `closeAt`, um plano em vigor ou um termo anual pago
  encerram a linha como `recovered`, sem encerrar a organização. Contratar a
  encerra na hora, na transação que grava o plano pago ou o termo anual, e
  desistir depois não a reabre: a dívida antiga não volta (decisão do dono de
  27/12/2026, #1375; prova: `platform/convex/delinquency.test.ts` › "contratar o
  anual encerra a inadimplência na hora, e desistir %s dá o mesmo resultado").
  Checkout aberto e pagamento pendente não contam. O plano atribuído pela
  Freecorps (`usage:assignPlan`) só a encerra na verificação seguinte, se ainda
  estiver em vigor. Um novo vencimento depois disso abre outra linha e conta 70
  dias de novo. A linha que ainda estava aberta de um plano rescindido, ou
  anterior a um anual pago e rescindido, termina como `rescinded` na
  verificação seguinte e some da tela na hora.
- **Encerramento.** Em `closeAt`, `delinquency:check` confere de novo, na
  mesma transação, que nada disso mudou e abre o encerramento comum, com
  `requestedBy` `freecorps:delinquency`. Os 70 dias foram a janela de
  exportação: o expurgo começa na hora, sem a guarda D01, pelo
  [encerramento sem guarda](RETENTION.md#encerramento-sem-guarda-adr-0014), e a
  classe comercial da Freecorps fica até o prazo nominal da guarda. Uma
  assinatura que o Stripe ainda cobra, um Checkout aberto ou um
  [pagamento retido](BILLING.md#pagamento-retido-e-encerramento) para uma
  pessoa, mesmo anterior ao vencimento, adiam o encerramento um dia por vez e registram
  `organization.delinquency-closure-waiting` no log, com o motivo
  (`card-billing` ou `held-payment`). Quem resolve é uma pessoa: o operador
  confere a assinatura no Stripe ou acerta o pagamento (reembolso ou plano) e
  o marca com `billing:resolveReview`. O Checkout vencido
  (`unread-checkout`) e as faturas (`unread-payment`) sem leitura recente no
  Stripe também adiam, de 30 em 30 minutos, mas se resolvem sozinhos e têm limite
  ([pagamento sem leitura](BILLING.md#pagamento-sem-leitura-e-encerramento)).
- **Arquivo frio.** A inadimplente não vai para o arquivo frio
  (`ARCHIVE_OPEN_ORGANIZATION`), e o encerramento sem guarda também não
  (`ARCHIVE_CLOSURE_NOT_ELIGIBLE`).

Cada passo é refeito a partir do estado gravado; repetir ou atrasar um passo
não muda o resultado. `delinquency:overdue '{"before":<epoch em ms>}'` lista as
linhas abertas com `closeAt` vencido.

O console mostra o prazo em todas as páginas da organização, pelo campo
`delinquency` de `organizations.context`. Só owner e admin, que leem a cobrança
e recebem os e-mails, veem as datas e o caminho até Cobrança; os outros papéis
leem que o plano está fora da vigência e a quem recorrer. Um plano atribuído
só muda a linha para `recovered` na próxima verificação; até lá, o servidor
manda em `covered` a vigência do plano e do termo anual posteriores ao
vencimento, e o console esconde o aviso enquanto uma delas vale, para qualquer
papel. Uma fatura paga depois do período cobrado fica em análise
(`LATE_PAYMENT`) e não tira o aviso. Passado `closeAt` com o encerramento
adiado, o aviso diz que o prazo terminou e que a organização continua aberta.

## Termos de uso

A organização contrata pelos termos de uso, com a cláusula de operadora,
aceitos por um owner no console (#586). Os textos, as versões e o calendário de
cada uma estão em [Termos](../termos/README.md#termos-de-uso).

- **Criação.** `termsOfUse.current` devolve a versão em vigor ao formulário
  de criação. `organizations.create` recebe a versão que a pessoa leu
  (`termsOfUse`) e grava o aceite na mesma transação; sem ela, ou com outra,
  responde `TERMS_OF_USE_OUTDATED` e não cria nada.
- **Versão nova.** Uma versão entra no console em `since` e passa a valer 30
  dias depois, à meia-noite de Brasília. O contexto da organização devolve a
  versão pendente e a data, e o console mostra o aviso a todos os membros. Só
  o owner aceita (`termsOfUse.accept`); os outros papéis leem o texto e são
  avisados de quem aceita. Aceitar de novo a versão que vale não grava outra
  linha.
- **Corte.** Passada a data sem aceite, a organização não cria comandos novos:
  `operations.reserve` e a admissão de importação respondem
  `TERMS_OF_USE_REQUIRED`, pelo console, pela API REST (403 `SCOPE_DENIED`),
  pelo SDK e pela conexão Stripe. Continuam a leitura, a exportação, os
  pedidos de titulares, o cancelamento de nota já emitida, a confirmação de
  um upload admitido, a resposta a um pedido repetido e o trabalho já aceito
  (retentativas e continuações, como a captura agendada). O aceite reabre na
  hora.
- **Registro.** `termsOfUse.status` mostra a versão em vigor, o aceite que
  vale e o pendente. O nome de quem aceitou vai só a owners e admins, como a
  lista de membros. Cada aceite grava `organization.terms-accepted` na
  atividade e uma linha em `termsOfUseAcceptances`
  ([guarda](RETENTION.md#aceite-dos-termos-de-uso)).
- **Aviso por e-mail (#594, #753).** Os termos e a política de privacidade
  prometem avisar cada versão nova por e-mail aos owners e admins, com 30 dias
  de antecedência ([Termos](../termos/README.md)). Cada publicação de um perfil
  com organizações chama `termsOfUseNotice.start` depois que a revisão serve;
  no worktree e na instalação hospedada independente, que nenhum script
  publica, o operador chama a mesma mutation pela CLI do Convex
  ([instalação própria](../operacao/instalacao-propria.md#convex-cloud-e-servidor-próprio-hospedado)).
  A falha dessa chamada não reprova a publicação, que já serve; a próxima
  publicação, ou a mesma chamada, retoma a varredura do cursor. `notify` grava
  a linha da organização e versão em `termsOfUseNotices` antes de agendar o
  envio, e uma linha já existente não envia de novo. O envio manda uma
  mensagem por destinatário, para nenhuma mostrar outro endereço, pelo canal
  do e-mail de contas ([e-mail](../operacao/email.md)): fora do
  desenvolvimento, só os endereços de `ACCOUNT_EMAIL_RECIPIENTS` recebem
  (`withheld` conta os outros), e não há reenvio automático. Cada versão da
  política tem a sua varredura, então nem uma versão mais nova nem uma correção
  dispensada (`noticeWaived`) cancelam o aviso de uma mudança anterior que
  ainda espera a vigência. O campo `subject` e o tipo `privacy-policy` do
  coletor ampliam o schema: depois de gravados, um código anterior à #753 não
  publica mais.

### Aviso dos termos: linhas presas

Duas situações deixam uma linha sem desfecho. `pending` antigo: o `deliver`
falhou antes de reservar a linha, ou a reserva lançou; nada saiu. `sending`
antigo: a reserva aconteceu e o `finish` não rodou; as mensagens podem ter
saído. Para conferir, rode no deployment do perfil, pela CLI do Convex com o
alvo conferido ([deploy](../operacao/deploy-producao.md)):

```sh
bunx convex run termsOfUseNotice:status '{"before":<epoch em ms de uma hora atrás>}' --deployment <deployment>
```

A resposta traz a varredura (`sweep`), as linhas por estado (`counts`), as
linhas `pending` e `sending` criadas antes de `before` (`stuck`), com
`createdAt` e, nas `sending`, `claimedAt`, e as linhas com destinatários
barrados pela allowlist (`withheld`), com `organizationId`, `state`,
`recipients` e `withheld`. `version` aceita outra versão; sem ela, vale a
vigente. Para o aviso da política, passe `"subject":"privacy-policy"` em
`status` (sem `version`, vale a mais nova não dispensada) e em
`resumePending`, que retoma todas as versões cujo aviso ainda é devido. Quando
o aviso de uma versão deixa de ser devido, `resumePending` não a retoma: as
linhas `pending` que sobrarem ficam assim, sem envio, porque o aviso já não tem
efeito.

- **`pending`:** `bunx convex run termsOfUseNotice:resumePending '{}' --deployment <deployment>`
  agenda de novo o envio das linhas `pending` antigas (`olderThanMinutes`
  muda o prazo), em lotes; repita enquanto `resumed` não for zero. Repetir é
  seguro: só uma reserva da linha vence, então um envio original atrasado e o
  retomado não mandam duas vezes.
- **`sending`:** não há reenvio automático nem comando de reenvio, porque o
  efeito é incerto. O operador confere no Ember Mail (`GET /emails` do
  projeto, [e-mail](../operacao/email.md#envio)) se saíram mensagens com o
  assunto do aviso perto de `claimedAt`, para os proprietários e
  administradores ativos da organização; o endereço não fica na linha nem no
  log. Se saíram, a linha fica como está. Se não saíram, ou se não dá para
  saber, o aviso do console continua valendo; o operador decide avisar os
  proprietários pelo suporte, fora da plataforma, e registra a decisão na
  issue da versão. A linha não muda de estado por isso.
- **`partial` e `unconfirmed`:** mesma regra de `sending`, sem reenvio; o log
  `terms_of_use_notice_delivery` diz quantos o provedor confirmou.
- **Destinatários barrados (`withheld`):** os proprietários e administradores
  fora de `ACCOUNT_EMAIL_RECIPIENTS` não recebem o e-mail dessa versão, nem
  depois. A linha é final: nenhuma retentativa, publicação ou
  `resumePending` a envia de novo, e ampliar a allowlist depois não
  reenvia. O aviso do console não depende do e-mail: enquanto a organização
  não aceitar a versão, ele aparece a todos os membros que entram no console,
  e só um owner aceita. A lista em `withheld.rows` diz ao operador quais
  organizações não receberam o e-mail, ou o receberam só em parte; ele decide
  avisá-las por outro meio, pelo suporte, fora da plataforma, e registra a
  decisão na issue da versão. Na instalação, `ACCOUNT_EMAIL_RECIPIENTS=*`
  tira a allowlist (#428), e ninguém fica em `withheld`
  ([e-mail](../operacao/email.md)).
