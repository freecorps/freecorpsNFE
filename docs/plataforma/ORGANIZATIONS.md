# Organizações, membros e convites

Organização é o espaço que reúne uma equipe e seus dados privados. Membership
é o vínculo de uma identidade verificada com esse espaço, incluindo o papel
e o estado do acesso. Convite é uma concessão proposta a um e-mail; só o aceite
pela identidade verificada correspondente cria ou reativa o membership.
Uma conta pode participar de várias organizações com papéis diferentes.

A sessão Better Auth dura sete dias e, ao ser consultada após 24 horas desde
a criação ou última renovação, passa a valer por mais sete dias, sem passar de
30 dias desde o login (`SESSION_MAX_AGE`); depois disso, pede login de novo. Fechar o site
e voltar no mesmo navegador preserva o login enquanto a sessão estiver válida
e o armazenamento da origem não tiver sido apagado. Logout, revogação e
recuperação de senha continuam invalidando a sessão no servidor. Sessões
já vencidas exigem novo login; a mudança de prazo não as reativa.

Ativar a emissão real, criar ou rotacionar uma chave de API e enviar um
certificado A1 exigem um login por senha feito nos últimos 15 minutos
(`requireRecentLogin`, em `platform/convex/lib/organizationAccess.ts`). A
renovação da sessão não conta como login. Sem isso, o servidor recusa com
`RECENT_LOGIN_REQUIRED`, depois da checagem de papel, e não grava nada. O
console então pede a senha da conta, entra de novo e repete a ação uma vez
(`apps/console/src/session/recent-login.tsx`).

A verificação em duas etapas é opcional para cada pessoa, em "Minha conta":
um aplicativo autenticador (TOTP, plugin `twoFactor` do Better Auth) e dez
códigos de recuperação de uso único, guardados cifrados. Ativar, desativar e
gerar novos códigos pedem a senha; a ativação só termina quando o primeiro
código do aplicativo confere. Com ela ativa, `/sign-in/email` não abre sessão:
responde `twoFactorRedirect` e o console pede o código do aplicativo ou um
código de recuperação, inclusive no diálogo de login recente. Dez códigos
errados seguidos bloqueiam a verificação por 15 minutos (padrão do plugin), e
as rotas `/two-factor/*` que conferem senha ou código têm a janela de cinco
pedidos por minuto e IP. Código por e-mail não é segundo fator aqui: o servidor
recusa `/two-factor/send-otp`, `/two-factor/verify-otp` e a ativação com
`method: "otp"` (`TWO_FACTOR_METHOD_UNAVAILABLE`). Quem perde o aplicativo e
os códigos de recuperação não recupera a conta sozinho pelo e-mail: a
recuperação de senha não desliga o segundo fator.

## Matriz do recorte B02/F01

| Operação                                                           | Owner | Admin | Developer | Operator | Viewer |
| ------------------------------------------------------------------ | ----- | ----- | --------- | -------- | ------ |
| Ver contexto próprio e trocar organização                          | Sim   | Sim   | Sim       | Sim      | Sim    |
| Ver membros, convites e atividade                                  | Sim   | Sim   | Não       | Não      | Não    |
| Alterar nome da organização                                        | Sim   | Sim   | Não       | Não      | Não    |
| Convidar/alterar/remover developer, operator ou viewer             | Sim   | Sim   | Não       | Não      | Não    |
| Convidar/alterar/remover admin ou owner                            | Sim   | Não   | Não       | Não      | Não    |
| Remover ou rebaixar o último owner                                 | Não   | Não   | Não       | Não      | Não    |
| Ampliar o próprio papel                                            | Não   | Não   | Não       | Não      | Não    |
| Encerrar a organização                                             | Sim   | Não   | Não       | Não      | Não    |
| Aceitar os termos de uso                                           | Sim   | Não   | Não       | Não      | Não    |
| Manter ativa no aviso de encerramento (Sandbox ou Gratuito parado) | Sim   | Sim   | Não       | Não      | Não    |
| Exportar a organização durante o encerramento                      | Sim   | Sim   | Não       | Não      | Não    |

Criar uma organização exige conta verificada e concede owner ao criador. O
papel que a pessoa possui em outra organização não interfere nessa criação.
Com uma versão dos [termos de uso](#termos-de-uso) em vigor, o criador também
os aceita no mesmo formulário.
Os papéis operator/viewer de `validationAccess` só autorizam o console de
validação. A navegação do protótipo usa os mesmos cinco nomes, mas continua
sintética e não concede acesso a nenhuma organização persistida.

Projetos, empresas, documentos, chaves e integrações seguem os contratos
próprios, como [COMPANIES.md](COMPANIES.md) e [PROJECTS.md](PROJECTS.md). Os flags de capacidade compartilhados representam o
limite do papel; não substituem concessões por projeto/empresa. Developer
não recebe permissão fiscal adicional. A simulação de importação e captura
usa operator, em conformidade com a
[referência do backend](arquitetura-backend.md#identidade-autorização-e-ambiente).

## Autorização e concorrência

Toda query/mutation pública resolve a identidade e a sessão pelo componente
Better Auth, exige e-mail verificado e consulta o membership ativo. Slug,
organizationId, membershipId, invitationId e papel enviados pelo cliente
nunca substituem essas verificações. Alvos de edição precisam pertencer à
mesma organização autorizada. A lista de memberships de uma pessoa, membros,
convites e atividade é paginada com índices e páginas de até 50 registros.
O nome da organização pode se repetir; onde o console lista organizações (a
lista em `/app`, o seletor da lateral, a paleta e "Excluir conta"), o endereço
(slug, único) aparece junto do nome para distingui-las.

`ownerCount` e `memberCount` são atualizados na mesma transação que cria,
aceita, remove ou altera um vínculo. O documento da organização participa
da concorrência otimista do Convex: duas remoções/rebaixamentos não podem
reduzir o número de proprietários a zero. Edições de membership exigem a
versão observada, recusando formulários antigos com `MEMBERSHIP_CHANGED`.

Todas as alterações de concessão/remoção e os estados de convite escrevem
`organizationAudit` na transação correspondente. O registro conserva ator,
alvo, ação, papéis anteriores/posteriores quando aplicáveis e horário do
servidor. Nenhum código de convite aparece na auditoria ou nos DTOs de lista.

## Ciclo do convite

1. O gestor informa e-mail, papel e, para developer, operator ou viewer, as
   empresas que a pessoa poderá acessar (veja
   [Empresas no convite](#empresas-no-convite)), e aciona **Enviar convite**. O código só
   chega à pessoa por e-mail: sem e-mail de contas (`accountPolicy`, fora do
   perfil local), `account.capabilities.invitationEmail` é `false` e o console
   não oferece o envio nem "Aceitar convite" nos menus. Enquanto essa resposta
   não chega, o formulário aparece com **Enviar convite** desabilitado, e a
   lista de empresas rola dentro de uma altura fixa.
2. Uma action gera 32 bytes aleatórios e envia apenas o SHA-256 para uma
   mutation interna. Ela revalida o gestor e reserva `sending`. Existe no
   máximo um convite válido pendente/em envio por organização e e-mail.
3. O adapter existente envia a mensagem. Uma mutation confirma `pending`
   apenas após aceite do destinatário pelo provedor, ou pelo coletor local.
   Resposta ambígua/falha deixa `delivery-failed`, sem autorização de aceite.
   Não há retry automático, cron, webhook ou envio na renderização da página.
4. A mensagem traz o link `/accept-invitation#code=…` e o código de 64
   caracteres. O código vai no fragmento, que o navegador não envia a nenhum
   servidor nem no Referer; o console o lê para a memória na abertura e o tira
   do endereço (um `?code=` de link antigo também é aceito e removido). Sem
   sessão, o console pede o login e volta ao convite (`?redirect=`), com o
   código ainda só em memória; uma recarga o perde e basta abrir o link de
   novo. Quem preferir cola o código num campo de texto visível. A pessoa
   confere organização, papel e empresas e confirma. A mutation de consumo revalida
   identidade, e-mail normalizado, prazo de 72 horas, estado pendente,
   concessão do emissor e ausência de encerramento da organização. O código continua de uso único e não é registrado
   em log, URL, `localStorage` ou `sessionStorage`.
5. O aceite, a criação/reativação do membership e as concessões das empresas
   ocorrem juntos. Uma segunda tentativa não consome novamente. Convite nunca
   sobrescreve membro ativo. A tela mostra o que foi concedido antes de abrir
   a organização.

Remoção ou alteração do papel do emissor invalida seus convites ainda abertos
pela versão do membership. Remover um destinatário revoga também os convites
pendentes para seu e-mail; só um novo convite pode restabelecer o acesso.
Revogar um convite na tela de membros pede confirmação, porque o link e o
código deixam de valer na hora. Revogação durante o envio impede que a
confirmação tardia o reative. Se o
processo parar em `sending`, uma nova ação explícita após um minuto substitui
essa reserva; o código anterior passa a revogado.

Limites transacionais: cinco criações de organização/minuto/identidade,
dez convites/minuto/emissor e três/minuto/destinatário. Conferência e aceite
compartilham vinte tentativas/minuto/identidade. Não há limite de organizações
silenciosamente aplicado às listas.

O serviço Cloudflare mantém remetente e destinatários explicitamente
configurados. A gestão de organizações não amplia a allowlist nem habilita envio externo em dev.
No ambiente local, `developmentMail` conserva temporariamente o código para
teste, acessível apenas pela função interna e credencial do operador;
`bun run worktree mail` mostra também o link do convite. A
retenção do coletor é de dez minutos; o convite no domínio expira em 72 horas.
O adapter não registra payload, código, credenciais ou resposta do provedor.

## Empresas no convite

Owner e admin acessam todas as empresas da organização pelo papel; o convite
para eles não leva empresas, e o console não oferece a escolha. Developer,
operator e viewer só acessam empresas com concessão (veja
[COMPANIES.md](COMPANIES.md#permissões)); para eles o gestor marca até 20
empresas no convite. O convite guarda só a intenção, em `companyIds`; nada é
concedido antes do aceite.

Até 10 empresas, a escolha é uma grade com todas. Acima disso, o console mostra
as marcadas no topo, uma lista de altura fixa e uma busca por nome ou início do
CNPJ. A busca é a query `companies.search`, só para owner e admin, que lê a
organização inteira pelo índice de texto `search_name` e, quando o texto pode
ser o início de um CNPJ, também pelo prefixo do CNPJ, e devolve no máximo 20
empresas (`companySearchLimit`). Texto acima de 160 caracteres é recusado com
`INVALID_SEARCH`; da busca por nome valem os 16 primeiros termos.

No envio, `invitations.send` recusa empresa removida ou de outra organização
com `COMPANY_UNAVAILABLE`, sem distinguir os dois casos, e lista para owner ou
admin, ou com mais de 20 empresas, com `INVALID_INVITATION_COMPANIES`. Ids
repetidos contam uma vez.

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
recusa com `INVITATION_PENDING` e as empresas do pendente ficam como estão;
depois de revogado, expirado ou com envio não confirmado, o convite novo leva
só as empresas escolhidas nele, sem herdar nem somar as do anterior, cujo
código deixa de valer.

Convite sem empresas continua válido: a pessoa entra sem ver empresas, a tela
do aceite avisa que o acesso depende de uma concessão, e um gestor a concede
em cada empresa. Convites criados antes do campo `companyIds` se comportam
assim.

A lista de convites mostra papel e empresas, com as removidas indicadas como
não concedidas; a tela de aceite mostra o mesmo antes da confirmação.

## Encerramento

Em **Configurações**, o owner encerra a organização digitando
o endereço dela. A mutation `organizationClosure.close` confere o papel e a
confirmação (`CONFIRMATION_MISMATCH`), recusa enquanto houver plano anual em
vigor ou agendado (`ANNUAL_TERM_ACTIVE`; o anual termina pelo suporte,
[BILLING.md](BILLING.md#plano-anual)) e registra
`organization.closure-requested`. Daí em diante, toda função da organização
responde `ORGANIZATION_CLOSED`, exceto o contexto e a exportação da
organização, com o seletor de ambiente que escolhe o que exportar
(`deployment.environments`, até o fim da janela). O console mostra o aviso com
as datas em toda rota e só abre a página de exportações; a casca não pede
outra função da organização encerrada, como os alertas, e o menu "Novo" e a
paleta de comandos deixam de oferecer ações de criação. Sem owner que consiga
entrar, a Freecorps encerra pela função interna `organizationClosure.closeByOperator`, recusada para organização com
plano não encerrado que não seja `free`, recibo ou pedido de plano aguardando
pagamento, liberação, conexão Stripe ou dado fiscal de produção
([checagens](RETENTION.md#encerramento-implementado-d01)). A Freecorps também
encerra, depois de um aviso de 30 dias, a organização que só teve Sandbox e
ficou 90 dias sem atividade
([organização só com Sandbox](#organização-só-com-sandbox)), e, no 70º dia
depois do vencimento, a que deixou de pagar o plano
([inadimplência](#inadimplência)).

A exportação fica disponível por 30 dias. Depois, cadastro, membros,
convites, certificados, chaves, integrações e a própria organização são
excluídos em até 7 dias. Desde 08/01/2027, vigência dos termos de uso 1.5,
os documentos fiscais saem logo depois, sem a guarda D01; ficam só os
registros comerciais e de cobrança, a classe `decision`, os registros de
acesso e os pedidos de titulares
([sem guarda](RETENTION.md#encerramento-sem-guarda-adr-0014), #499). O
console diz qual das regras vale antes e depois do pedido. No encerramento
pedido antes dessa data (D01), documentos fiscais, operações e registros de
cobrança continuam guardados até 31/12 do quinto ano seguinte ao
encerramento, salvo retenção legal, até o
[expurgo dos encerrados sob D01](RETENTION.md#expurgo-dos-encerrados-sob-d01).
Uma organização que nunca teve dados de Produção perde os dados fiscais logo
depois do expurgo
([organização sem Produção](RETENTION.md#organização-sem-produção-decidido-em-27102026)),
e a encerrada por inadimplência ou pelo Gratuito parado não tem janela nova:
o expurgo e a remoção dos dados fiscais começam no encerramento. Classes, prazos, recuperação após restore e
prova estão em [Retenção](RETENTION.md#encerramento-implementado-d01). Não há
reabertura pelo console.

## Gratuito parado

O nome é o da #498: o plano que então era gratuito virou o Sandbox na #708, e a
regra vale para a organização sem plano pago (`free_idle`) com dados de
Produção, como as anteriores à #708. Uma organização aberta no Sandbox (o antigo
Gratuito), ou sem plano, com dados de Produção e 12
meses (365 dias) sem atividade recebe aviso e tem 60 dias para exportar. Sem
atividade nesse prazo, a Freecorps a encerra e apaga os dados, sem nova janela
e sem a guarda D01
([ADR 0014, §§3-4](../adr/0014-guarda-so-com-a-conta-ativa.md#3-gratuito-parado);
termos de uso 1.5, seção 9). Conta como atividade o mesmo que no aviso da
organização só com Sandbox: mudança na organização ou no plano, consumo em
`usageEvents`, eventos de `capacityEvents` (inclusive leituras REST, downloads
e a própria exportação) e a leitura de documentos ou emissões no console
(`archiveNotice.markFiscalRead`, no máximo uma marca por dia). Login isolado
não conta.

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
  (`organizations.context`, campo `idleClosure`, a mesma resposta de
  `sandboxClosure.status`) e traz também o `kind`. O console mostra, em todas
  as páginas da organização, a data do encerramento, em Brasília, que ela está sem uso há 12 meses, que os dados e os documentos
  fiscais são apagados sem novo prazo para exportar, que a guarda exigida em
  lei é do emitente e do destinatário e que a conta de cada pessoa continua.
- **Durante os 60 dias.** A organização segue aberta e usa tudo, inclusive a
  exportação. Qualquer atividade, "Manter ativa" (`sandboxClosure.keepActive`,
  como no aviso só com Sandbox) ou um plano pago faz o encerramento cancelar
  o aviso, e os 12 meses recomeçam.
- **Encerramento.** Passado `closeAt`, o operador chama
  `sandboxClosure:close`, que confere de novo, na mesma transação, o plano, a
  Produção, o encerramento e a atividade desde o aviso. Se algo mudou, o aviso
  termina `cancelled`. Senão, abre o encerramento com `requestedBy`
  `freecorps:free-inactive` e `withoutGuard`: `exportUntil` é o próprio
  pedido, o expurgo começa na hora e os documentos fiscais saem logo depois,
  pelo [encerramento sem guarda](RETENTION.md#encerramento-sem-guarda-adr-0014).

Nenhuma organização aberta vai mais para a custódia fria da ADR 0009:
`coldArchive:notice` recusa organização aberta com
`ARCHIVE_OPEN_ORGANIZATION`, e `coldArchive:freeze` recusa um run antigo de
organização aberta. Saíram o aviso de arquivamento, o e-mail dele e o "Manter
ativa" do arquivo (`archiveNotice.keepActive`).

## Organização arquivada

Desde a ADR 0014, nenhuma organização aberta chega a esses estados: a seção
descreve o que o código ainda faz com um run aberto criado antes, o que não
aconteceu no hospedado, onde `FNFE_COLD_ARCHIVE` nunca foi ligado. A
organização encerrada sob o D01 continua podendo ir ao arquivo.

Do congelamento ao fim da reidratação (run em `frozen`, `sealed`,
`verified`, `deleting`, `archived` ou `restoring`), a organização continua
aberta, mas os dados fiscais e as admissões ficam fora de alcance
([ADR 0009, §§2-3](../adr/0009-custodia-fria-de-organizacoes-abertas.md#2-a-organização-continua-aberta)).
As regras valem para todos os estados, da organização encerrada e da aberta.

Continua permitido, em qualquer desses estados, pelo console:

- revogar chave de API (`keys.revoke`), certificado (`certificates.revoke`)
  e desligar conexão Stripe (`stripe.updateConnection` com `active: false`,
  sem mudar nome nem configuração); a revogação de uma credencial vazada
  nunca é bloqueada pelo arquivo;
- revogar o acesso de um projeto a uma empresa (`projects.revokeCompany`),
  retirar a liberação da captura (`captureRelease.disable`), desligar um
  endpoint de webhook (`webhooks.update` com `active: false` e os outros
  campos iguais) e rotacionar seu segredo (`webhooks.rotate`);
- remover membro e cancelar convite;
- pedir o encerramento (owner). O pedido é aceito; o expurgo espera, e confere
  de novo a cada hora, enquanto o run estiver em `deleting` ou `restoring`;
- ler o que não é fiscal: membros, convites, atividade da organização,
  empresas, membros e atividade da empresa, projetos, chaves, certificados,
  conexões Stripe, liberação da captura, endpoints de webhook, termos de uso,
  plano, cobrança, uso e o estado do arquivo (`archiveNotice.status` e o
  campo `custody` de `organizations.context`, que o console lê);
- contratar, renovar ou mudar de plano só em `archived`: do congelamento à
  remoção e durante a reidratação, a troca recebe `ORGANIZATION_ARCHIVING`
  (`allocateOffer`, `usage:assignPlan` e o início do Checkout e da mudança de
  renovação). Um plano novo numa organização arquivada não retoma a captura.

Toda outra escrita e toda leitura fiscal (Início, documentos, importações,
emissões, operações, exportações, entregas de webhook, diagnóstico) recebem
`ORGANIZATION_ARCHIVED`. A reativação e a exportação assistida ainda são
pedidas ao suporte; o console não tem esses botões.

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

O console mostra, em todas as páginas da organização, o estado do arquivo:
"Arquivamento da organização em curso", "Organização arquivada desde" a data
em Brasília (a prova do pacote, `verifiedAt`) ou "Reativação da organização em
curso", com o motivo, o que continua disponível e o caminho de volta, sem
sugerir retomada imediata. Uma página de dados fiscais mostra no lugar do
conteúdo que eles ficam indisponíveis até a reativação.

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

- **Console.** `sandboxClosure.status`, lida por qualquer membro ativo,
  devolve o aviso pendente (`noticeId`, `closeAt`) e `canAct` para owners e
  admins; sem aviso, `null`. O contexto da organização
  (`organizations.context`) traz a mesma resposta no campo `idleClosure`, e é
  dele que o console lê o aviso, no mesmo desenho das páginas (#621);
  `sandboxClosure.status` fica para as abas abertas antes. Com a organização
  encerrada, o campo é `null`, e `sandboxClosure.status` recusa com
  `ORGANIZATION_CLOSED`. O console mostra, em todas as páginas da
  organização, a data a partir da qual ela será encerrada, em Brasília, que
  ela não tem documento com validade fiscal, que os dados são apagados depois
  do encerramento e que a conta de cada pessoa continua.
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
  `cancelled` e nada é encerrado. Senão, abre o mesmo encerramento do owner
  (`requestedBy` `freecorps:sandbox-inactive`, `organization.closure-requested`
  com o ator `operator:freecorps`), com os 30 dias de exportação e o
  [expurgo antecipado do Sandbox](RETENTION.md#organização-sem-produção-decidido-em-27102026).
  O aviso sai com o expurgo do encerramento.

## Inadimplência

Um plano pago do catálogo (Intermediário ou Grande) cuja renovação não é
paga deixa a organização inadimplente
([ADR 0014, §2](../adr/0014-guarda-so-com-a-conta-ativa.md#2-inadimplência-bloqueio-no-vencimento-e-70-dias-para-exportar);
termos de uso 1.5, seção 5A). Não há carência:

- **Vencimento.** Entradas e operações novas já recebem `PLAN_INACTIVE` no
  fim do período pago, como antes. Leitura, download e exportação continuam.
  A tarefa agendada no fim do plano (`plans:refreshExpiry`) agenda
  `delinquency:open` para seis horas depois, porque o Stripe cobra a
  renovação cerca de uma hora após o fim do período. Se o plano daquela
  versão continua vencido e a assinatura de cartão ainda estava para renovar
  (não cancelada nem marcada para não renovar), abre uma linha em
  `delinquencies`, com `dueAt` (o fim do plano) e `closeAt` (70 dias depois,
  nunca antes de 08/01/2027, a vigência dos termos 1.5 para quem já existia).
  Cancelar, "Não renovar" ou rescindir não abrem a linha: cancelar o plano
  não encerra a organização (termos 1.5, seção 5A), que fica sem plano em
  vigor. Plano Sandbox, personalizado, atribuído sem tier ou coberto por um
  termo anual pago também não abrem.
- **Avisos.** Na abertura, e de novo 10 dias antes de `closeAt`, sai um
  e-mail a cada owner e admin ativo, pelo mesmo canal e
  regras dos avisos de encerramento: o vencimento, a data do fim, o que é
  apagado, que a guarda dos XML é obrigação do cliente e o caminho de volta.
  Cada e-mail sai uma vez (`dueMail` e `reminderMail`).
- **Recuperação.** Até `closeAt`, um plano em vigor (a renovação paga pelo
  Smart Retries ou um plano novo contratado no console) ou um termo anual
  pago encerram a linha como `recovered`, sem encerrar a organização. Um novo
  vencimento depois disso abre outra linha e conta 70 dias de novo.
- **Encerramento.** Em `closeAt`, `delinquency:check` confere de novo, na
  mesma transação, que nada disso mudou e abre o encerramento comum, com
  `requestedBy` `freecorps:delinquency` e `organization.closure-requested`
  com o ator `operator:freecorps`. Os 70 dias foram a janela de exportação:
  o expurgo começa na hora (`exportUntil` igual a `requestedAt`), e o
  encerramento não tem a guarda D01 (`withoutGuard`): os documentos
  fiscais saem logo depois do expurgo, pelo
  [encerramento sem guarda](RETENTION.md#encerramento-sem-guarda-adr-0014),
  e a classe comercial da Freecorps fica até o prazo nominal da guarda. Uma assinatura que o Stripe
  ainda cobra, um Checkout aberto ou um pagamento recebido depois do
  vencimento que espera uma pessoa (concessão bloqueada, como
  `LATE_PAYMENT`, uma admissão recusada ou um pagamento duplicado, sem
  `resolvedBy`) adiam o encerramento um dia por vez e registram
  `organization.delinquency-closure-waiting` no log, com o motivo
  (`card-billing` ou `held-payment`). Quem resolve é uma pessoa: o operador
  confere a assinatura no Stripe ou acerta o pagamento (reembolso ou plano) e
  grava `resolvedBy`.
- **Arquivo frio.** Como toda organização aberta, a inadimplente não vai
  para o arquivo frio (`ARCHIVE_OPEN_ORGANIZATION`), e o encerramento sem
  guarda também não (`ARCHIVE_CLOSURE_NOT_ELIGIBLE`).

Cada passo é refeito a partir do estado gravado, com no máximo 7 dias entre
duas conferências; repetir ou atrasar um passo não muda o resultado.
`delinquency:overdue '{"before":<epoch em ms>}'` lista as linhas abertas com
`closeAt` vencido. A linha sai com o expurgo do encerramento. O console ainda
não mostra o prazo; ele mostra o plano vencido e a fatura em aberto
([Cobrança](BILLING.md#políticas-decididas-em-28102026)).

## Termos de uso

A organização contrata pelos termos de uso, com a cláusula de operadora,
aceitos por um owner no console (#586). Os textos e as versões estão em
[Termos](../termos/README.md#termos-de-uso). A versão em vigor é
`termos-de-uso-2026-12-13` (1.8), que entrou no console em 13/12/2026 e
substituiu a 1.7, de 12/12/2026, a 1.6, de 11/12/2026, a 1.5, de 09/12/2026, a 1.4, de 09/11/2026, a 1.3, de 05/11/2026 (#169), a 1.2, de
04/11/2026 (ADR 0012), a 1.1, de 02/11/2026 (#142), e a 1.0, de 01/11/2026
(#428): as organizações criadas desde então a aceitam na criação, e as que já
existiam têm até 12/01/2027, meia-noite de Brasília, para aceitar.

- **Criação.** `termsOfUse.current` devolve a versão em vigor ao formulário
  de criação. `organizations.create` recebe a versão que a pessoa leu
  (`termsOfUse`) e grava o aceite na mesma transação; sem ela, ou com outra,
  responde `TERMS_OF_USE_OUTDATED` e não cria nada.
- **Versão nova.** Uma versão entra no console em `since` e passa a valer 30
  dias depois, à meia-noite de Brasília. O contexto da organização
  (`organizations.context`) devolve a versão pendente e a data, e o console
  mostra o aviso a todos os membros. Só o owner lê e aceita no aviso
  (`termsOfUse.accept`); os outros papéis leem o texto e são avisados de quem
  aceita. Aceitar de novo a versão que vale não grava outra linha.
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

- **Aviso por e-mail (#594).** A seção 11 promete avisar cada versão nova por
  e-mail aos proprietários e administradores, com 30 dias de antecedência.
  Cada publicação de um perfil com organizações chama a mutation interna
  `termsOfUseNotice.start` depois que a revisão serve: o sandbox hospedado
  (`scripts/deploy/deploy-platform.mjs`, release, revisão sem mudança e bootstrap), a
  validação (`scripts/validation/deploy-validation.mjs`) e a instalação própria local
  (`scripts/selfhost.mjs up`). No worktree e na instalação hospedada
  independente, que usa o mesmo perfil `APP_ENV=installation` do sandbox
  hospedado, mas que nenhum script publica, o operador
  chama a mesma mutation pela CLI do Convex
  ([instalação própria](../operacao/instalacao-propria.md#convex-cloud-e-servidor-próprio-hospedado)).
  `start` não faz nada sem versão em vigor, com o
  e-mail de contas desligado ou com a varredura da versão já concluída. Senão,
  ela cria a varredura da versão (`termsOfUseNoticeRuns`) ou a retoma do
  cursor, com uma nova geração que encerra a cadeia anterior. A falha dessa
  chamada não reprova a publicação, que já serve: o recibo registra
  `termsOfUseNotice.state: "failed"` (no self-host local, só o log; na
  instalação independente, a saída da CLI), e a próxima
  publicação, ou a mesma chamada pelo operador, retoma. Cada lote (`batch`)
  lê 100 organizações e agenda um `notify` por organização. `notify` confere
  que a versão ainda é a vigente, que a organização existe, não tem
  encerramento e não aceitou a versão, e grava a linha da organização e
  versão em `termsOfUseNotices` (índice `by_organizationId_and_version`)
  antes de agendar o envio: a linha já existente, de uma retentativa, de
  outra cadeia ou de outra publicação, não envia de novo. O envio (`deliver`)
  reserva a linha (`pending` → `sending`), lê os `owner` e `admin` ativos
  pelo índice do papel (`by_organizationId_and_state_and_role`, em páginas,
  sem ler os outros membros) e manda **uma mensagem por destinatário**, em
  texto, com o nome da organização, a versão, a data de vigência e o link
  `/termos/uso/<versão>`; nenhuma mensagem mostra outro endereço, e um bounce
  fica só com o seu. O canal é o do e-mail de contas, com as mesmas regras:
  fora do desenvolvimento, só os endereços de `ACCOUNT_EMAIL_RECIPIENTS`
  recebem (`withheld` conta os outros), e não há reenvio automático. A linha
  termina `sent` quando o provedor aceita todas as mensagens, `partial`
  quando aceita só parte, `unconfirmed` quando nenhuma (recusa, timeout ou
  resposta sem o destinatário), com `recipients` e `confirmed`; fora de
  `sent`, uma linha `terms_of_use_notice_delivery` vai ao log, sem endereço.
  Termina `skipped` sem destinatário possível, com a versão trocada ou com o
  e-mail de contas desligado entre o `notify` e o envio. O estado olha só os
  destinatários autorizados: com `withheld` acima de zero, a linha pode
  terminar `sent` (ou `partial` e `unconfirmed`, conforme o provedor) mesmo
  com proprietários ou administradores fora da allowlist, e `skipped` quando
  todos ficaram fora; `status` lista essas linhas
  ([destinatários barrados](#aviso-dos-termos-linhas-presas)). No perfil de
  desenvolvimento (`APP_ENV=development`), o dos worktrees e da instalação
  própria local de `scripts/selfhost.mjs`, não há allowlist e o coletor
  guarda as mensagens (`mail:inbox`, tipo `terms-of-use`). A instalação
  hospedada independente (`APP_ENV=installation`) segue a regra de fora do
  desenvolvimento: Cloudflare e allowlist, ou nada com `EMAIL_MODE=disabled`.

- **Aviso da política de privacidade (#753).** A seção 9 da política promete
  o mesmo aviso, com 30 dias, a uma mudança no tratamento. A mesma chamada a
  `start` abre, com as mesmas tabelas, lotes, canal e regras, uma varredura
  para cada versão de `PRIVACY_POLICY_ARCHIVE` cujo aviso ainda é devido: a
  que ainda não vale, ou que vale desde o dia da publicação (mudança exigida
  por lei ou segurança, `shortNotice`, avisada nesse dia), e cujo arquivo não
  registra `noticeWaived`, o motivo de o mantenedor dispensar o e-mail (uma
  correção que não muda o tratamento, por exemplo). Cada versão tem a sua
  varredura, então nem uma versão mais nova nem uma correção dispensada
  cancelam o aviso de uma mudança anterior que ainda espera a vigência. Uma
  versão que já vale, fora do dia da publicação, não é avisada. A política não
  é aceita: toda organização aberta com proprietário ou administrador ativo
  recebe, tenha ou não aceitado os termos. As linhas levam `subject:
  "privacy-policy"`, a mensagem traz a data de publicação, a de vigência e o
  link `/privacidade/<versão>`, e o coletor local usa o tipo `privacy-policy`.
  O desfecho da versão mais nova devida volta em `privacyPolicy` na resposta
  de `start` e em `termsOfUseNotice.privacyPolicy` no recibo. O campo
  `subject` e o tipo `privacy-policy` do coletor ampliam o schema: depois de
  gravados, um código anterior à #753 não publica mais.

### Aviso dos termos: linhas presas

Duas situações deixam uma linha sem desfecho. `pending` antigo: o `deliver`
falhou antes de reservar a linha, ou a reserva lançou; nada saiu. `sending`
antigo: a reserva aconteceu e o `finish` não rodou; as mensagens podem ter
saído. Para conferir, rode no deployment do perfil, pela CLI do Convex com o
alvo conferido ([deploy](../operacao/deploy-producao.md)):

```sh
bunx convex run termsOfUseNotice:status '{"before":<epoch em ms de uma hora atrás>}' --deployment <deployment>
```

A resposta traz a varredura (`sweep`), as linhas por estado (`counts`, até
1000 cada; `capped` acima disso) e até 100 linhas `pending` e `sending`
criadas antes de `before` (`stuck`), com `createdAt` e, nas `sending`,
`claimedAt`. Traz também as linhas com destinatários barrados pela allowlist
(`withheld`): quantas são (`count`, até 1000; `capped` acima disso) e até 100
delas (`rows`), em qualquer estado, com `organizationId`, `state`,
`recipients` e `withheld`, das que barraram mais destinatários para as que
barraram menos; além das 100, não há página seguinte. `version` aceita
outra versão; sem ela, vale a vigente. Para o aviso da política, passe
`"subject":"privacy-policy"` em `status` (sem `version`, vale a mais nova
não dispensada, ainda que outra anterior também esteja em envio; passe
`version` para ela) e em `resumePending`, que retoma todas as versões cujo
aviso ainda é devido. Quando o aviso de uma versão deixa de ser devido (ela
passou a valer, ou terminou o dia da publicação de uma versão de vigência
imediata), `resumePending` não a retoma: as linhas `pending` que sobrarem
ficam assim em `status`, sem envio, porque o aviso já não tem efeito.

- **`pending`:** `bunx convex run termsOfUseNotice:resumePending '{}'
  --deployment <deployment>` agenda de novo o envio das linhas `pending` da versão vigente (na política, de todas as versões cujo aviso ainda é devido) criadas há mais de 60
  minutos (`olderThanMinutes` muda o prazo), até 100 por chamada; repita
  enquanto `resumed` não for zero. Repetir é seguro: só uma reserva da linha
  vence, então um envio original atrasado e o retomado não mandam duas vezes.
- **`sending`:** não há reenvio automático nem comando de reenvio, porque o
  efeito é incerto. O operador confere no Ember Mail (`GET /emails` do
  projeto, [e-mail](../operacao/email.md#envio)) se saíram mensagens com o assunto do aviso perto de
  `claimedAt`, para os proprietários e administradores ativos da organização
  (`organizationId`); o endereço não fica na linha nem no log. Se saíram, a
  linha fica como está. Se não saíram, ou se não
  dá para saber, o aviso do console continua valendo; o operador decide
  avisar os proprietários pelo suporte, fora da plataforma, e registra a
  decisão na issue da versão. A linha não muda de estado por isso.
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
  decisão na issue da versão. Na validação a
  política de contas (`platform/account-policy.mjs`) exige a allowlist, com 1
  a 10 endereços. Na instalação, `ACCOUNT_EMAIL_RECIPIENTS=*` a tira (#428), e
  ninguém fica em `withheld`
  ([e-mail de contas](ACCOUNT-EMAIL.md#caminho-da-requisição-e-limites)).

## Escopo e evidência

O código usa o Web Crypto do [runtime Convex](https://docs.convex.dev/functions/runtimes)
e preserva o contrato do [envio REST da Cloudflare](https://developers.cloudflare.com/email-service/api/send-emails/rest-api/).
As provas locais, matriz negativa e recibos estão em evidence/66.
Esta entrega não conclui empresas/projetos (gestão de empresas), chaves (gestão de projetos e chaves), todo o marco
M1 nem valida envio externo real de convites. O PR teve base na antiga
`feat/fiscal-platform-v1`; a plataforma hoje é integrada em `main`.
