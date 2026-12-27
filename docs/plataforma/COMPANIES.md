# Empresas e primeiros passos

Contrato B02/F02 implementado na gestão de empresas, sobre os memberships da
[gestão de organizações](ORGANIZATIONS.md). Empresa pertence a uma organização. O par
organização+CNPJ é sua identidade de cadastro, protegido na transação que
consulta o índice e insere o documento. O mesmo CNPJ em outra organização
não compartilha dados, permissões nem estado do onboarding.

## Cadastro e origem

CNPJ é texto do formulário até o banco. O normalizador aceita 14 posições
ou a máscara completa, converte letras ASCII para maiúsculas e remove apenas
a pontuação prevista. Preserva zeros, rejeita formato inválido e confere os
dois DVs por módulo 11, usando ASCII menos 48. A
[fixture identificada](../../packages/contracts/fixtures/cnpj.json) inclui o
exemplo alfanumérico oficial e um exemplo numérico sintético com seus cálculos.
Isso valida a estrutura do identificador, não sua existência na Receita.
Não há campo CPF neste recorte.

Nome e endereço são declarados pelo gestor. A atualização exige versão atual,
mantém CNPJ fixo e grava autor, data e origem dos campos. Repetir cadastro com
o mesmo CNPJ retorna a empresa existente, sem substituir seus dados. A UI
explica a recuperação e oferece um link para essa empresa. Pedidos concorrentes
que criam a mesma identidade resultam em uma empresa e um evento de criação.

O cadastro aceita dados da [consulta antes do cadastro](REGISTRY.md#consulta-antes-do-cadastro).
`companies.create` recebe opcionalmente
`registry: {lookupId, expectedCacheVersion, fields}`, com `fields` entre
`name` e `address`. Na mesma transação, o servidor exige consulta da própria
organização para o mesmo CNPJ, não expirada, sem cota esgotada, e cache
encontrado, vigente, sem restrição e na versão revisada; outra versão é
`REGISTRY_CHANGED`. Os campos marcados recebem os valores do cache, nunca os
enviados, com origem `registry`; os demais seguem os valores digitados e a
origem `declared`. Os valores enviados, de todos os campos, passam pela
validação do cadastro e ficam como `before` em `registryApplications`, com o
evento `company.registry_applied`. O console envia nos campos marcados os
próprios valores consultados, porque um campo marcado mostra o valor da fonte;
nesses campos, `before` e `after` coincidem. Se a empresa já existe, a resposta é
`reused: true` e nada é alterado. Endereço consultado incompleto é recusado
pela mesma validação; o cadastro manual continua disponível. No console, cada
campo mostra o valor consultado, enquanto "Usar nome" ou "Usar endereço" está
marcado e a consulta vale, ou o que a pessoa digitou, mesmo vazio. A consulta
encontrada marca só os campos sem nada digitado, e nunca um endereço
incompleto. Editar um campo consultado o desmarca e torna o texto editado o
valor digitado; desmarcar volta ao digitado. Assim, texto da fonte só é salvo
como `declared` depois de editado. A página da empresa mostra a origem de cada
campo no cadastro.

## Exclusão de cadastro feito por engano

O CNPJ não muda depois do cadastro. Um CNPJ errado se corrige excluindo a
empresa e cadastrando de novo. `companies.remove` exige gestor, a versão atual
e o CNPJ digitado como confirmação (`CONFIRMATION_MISMATCH` se não confere).
A demonstração não é excluída. Só sai a empresa sem histórico:
`COMPANY_HAS_HISTORY` recusa quando há documento, artefato ou listagem,
importação, emissão, sequência ou simulação de DPS, evento do gate de
produção, captura, concessão a projeto (ativa ou revogada, que cobre chaves,
operações e exportações), webhook, conexão Stripe ou certificado que não seja
uma tentativa `rejected`; um certificado ainda em envio ou validação também
recusa. A consulta `companies.deletion` responde se a exclusão é possível; o
console só mostra o formulário nesse caso, na aba Resumo.

Na mesma transação saem concessões de membros, histórico da empresa,
tentativas de certificado rejeitadas com sua trilha, perfil NFS-e, sugestões
cadastrais aplicadas e o gate da empresa; a seleção do onboarding que apontava
para ela fica vazia. O CNPJ volta a ficar livre na organização. A trilha
operacional da organização registra `company.deleted`. Para deixar de usar uma
empresa com histórico, o caminho é [arquivar](#arquivar-e-reativar).

O tipo `CompanySuggestion` preparou B08 com nome/URL da fonte, data da consulta,
data de atualização da fonte quando conhecida e campos sugeridos. A
[consulta cadastral](REGISTRY.md) implementa B08: mostra a origem e permite
selecionar e confirmar os campos. Os comandos não aceitam origem externa
enviada pelo cliente. A ausência de consulta não bloqueia cadastro manual.
No REST de empresas, `registryStatus: not-consulted` e
`fiscalAccess: not-configured` continuam marcadores fixos de compatibilidade.

## Arquivar e reativar

`companyArchive.archive` e `companyArchive.reactivate` (#1040) são só do painel
e só de gestor; a demonstração não é arquivada. O que a empresa arquivada recusa
e o que continua está em
[OPERATIONS.md](OPERATIONS.md#empresa-arquivada). O que o código não diz:

- **O comando fica fora de `companies.ts`.** Ele chama `stopCompany`, que é do
  domínio `closure`, e `companies.ts` não pode importar esse domínio (prova:
  `platform/convex/moduleLayers.test.ts` › "nem internal.* nem import da mesma
  altura sobem de domínio").
- **Repetir é inofensivo, em qualquer versão.** Pedir o estado em que a empresa
  já está responde `changed: false` sem gravar nada, porque é o que uma resposta
  perdida provoca. Mudar o estado exige a versão atual: um "arquivar" atrasado
  não desfaz a reativação feita depois dele (prova:
  `platform/convex/companyArchive.test.ts` › "em sequência, a repetição atrasada do arquivamento não arquiva de novo").
- **Nada volta sozinho.** Arquivar retira as liberações, pausa as capturas e
  para os monitores; reativar não religa nenhum deles, nem com a volta de uma
  chave geral. As conexões Stripe nunca são desligadas, para registrar
  pagamentos e reembolsos; depois de reativar, só emitem quando alguém confirma
  cada uma ([STRIPE.md](STRIPE.md#à-espera-de-confirmação)). O diálogo lista o que
  está ligado, e o aviso depois de reativar diz onde ligar ou confirmar.
- **O aviso lê o histórico das liberações.** Um bloqueio da Freecorps durante o
  arquivamento regrava o motivo da liberação, e só os eventos dizem o que o
  arquivamento desligou (prova: `platform/convex/companyArchive.test.ts` ›
  "bloqueio e desbloqueio da Freecorps enquanto arquivada não escondem o que ela desligou").
- **Nem todo aceito termina.** A NFS-e de Produção ainda não enviada é recusada
  com `ISSUANCE_TRANSPORT_DISABLED`, porque a liberação sai junto, e a ciência
  ainda não enviada termina em `ACCESS_REVOKED`, sem envio. As duas precisam de
  um pedido novo.
- **A vaga do plano continua ocupada.** Por isso reativar não confere limite nem
  plano ativo, e nunca fica impossível por causa deles.
- **Ligar de novo custa caro.** Uma parada longa pode perder notas, e liberar de
  novo revoga chaves de produção que podem atender outras empresas
  ([CAPTURE.md](CAPTURE.md#empresa-arquivada)). Quem só quer parar de emitir
  desliga a emissão, sem arquivar.

Arquivar tira a empresa da seleção dos primeiros passos, e reativar não a
devolve. A auditoria registra `company.archived` e `company.reactivated`.

## Permissões

| Papel na organização | Leitura da empresa     | Gestão do cadastro e concessões | Capacidade futura de operar documentos |
| -------------------- | ---------------------- | ------------------------------- | -------------------------------------- |
| Owner/admin          | Todas da organização   | Permitida                       | Permitida pelo papel                   |
| Operator             | Apenas concessão ativa | Negada                          | Permitida pelo papel e concessão       |
| Developer/viewer     | Apenas concessão ativa | Negada                          | Negada                                 |

As capacidades não configuram certificado nem habilitam uma operação fiscal.
Cada função autentica a sessão, confere membership ativo e organização do
recurso. Os membros sem gestão precisam de concessão explícita por empresa.
A concessão não amplia o papel vigente. Gestores herdam acesso; uma concessão
não pode retirar nem substituir esse acesso herdado.

Conceder/revogar exige as versões atuais de membership e concessão. Remover
um membro incrementa `companyAccessEpoch`, invalidando todas as concessões
anteriores em uma escrita. O campo é opcional para compatibilidade com os
memberships existentes, equivalendo a zero quando ausente. A reentrada por
convite conserva essa geração: as concessões anteriores não voltam, só as
empresas do convite novo, revalidadas no aceite
([Empresas no convite](ORGANIZATIONS.md#empresas-no-convite)), ou uma nova
concessão de um gestor. Mudanças de
papel recalculam capacidades em cada consulta, sem copiar permissões para a sessão.

Listas de empresas, membros e histórico são paginadas por índice. A UI usa
consultas reativas e remonta formulários ao mudar organização, empresa ou
versão de acesso. Uma empresa revogada desaparece da lista e da página aberta.
Um ID de empresa não disponível no contexto retorna o mesmo estado vazio,
sem informar a existência em outra organização.

## Perfil de emissão NFS-e

O perfil de emissão guarda os dados fiscais que a emissão usa; salvá-lo não
emite, não reserva número de DPS e não envia nada ao fisco. A emissão em
sandbox, com o provedor simulado, fica na tela Emissões NFS-e do console;
produção fica atrás de um gate por empresa ([ISSUANCE.md](ISSUANCE.md)). Não há
REST nem SDK para o perfil nesta fase.

Cada empresa declarada tem no máximo um perfil (`nfseProfiles`, função
`platform/convex/nfseProfiles.ts`). O servidor normaliza e valida todos os
campos em `platform/convex/lib/nfseProfile.ts`; o formulário repete as regras
só como orientação. O que as regras não deixam claro:

- **Inscrição municipal.** Opcional no cadastro, mas o canal de Campinas a
  exige para emitir. Vai na DPS só pelo canal de Campinas (IMA); a Sefin
  Nacional não a recebe (E0120).
- **Regime.** `regApTribSN` só existe para ME/EPP (`opSimpNac` 3) e é recusado
  nos demais. `formerSimples` só vale para não optante de São Paulo capital,
  que saiu do Simples e continua no Emissor Nacional, e muda apenas a
  [rota](ISSUANCE.md#são-paulo-capital).
- **Séries.** A série da DPS é a da Sefin Nacional. A de Campinas é opcional,
  na faixa de integração da Prefeitura (L0022), e vale só no canal
  `campinas-adn`; sem ela, vale a série principal se estiver na faixa.
- **Padrões gravados como ausência.** A regra de câmbio padrão (venda,
  arredondada, data da emissão) e o `comExt` padrão (`COM_EXT_DEFAULTS`) são
  gravados como ausência, e `reference` só quando é a data da fatura: o perfil
  salvo de novo com os padrões ou com a regra de antes da #381 não ganha
  versão. A emissão congela a regra em vigor no aceite
  ([regra de câmbio](ISSUANCE.md#regra-de-câmbio)).
- **`cTribMun`.** São os três dígitos que o município acrescenta ao
  `cTribNac`, como `001` em `010501001`; o código de nove dígitos é recusado.
  O `cTribNac` precisa começar pelo item e subitem da LC 116 da atividade.
  Duas atividades com a mesma classificação são recusadas.
- **Opções de exportação.** O local da prestação no país do tomador, a DPS sem
  `cPaisResult` e o grupo `comExt` só valem na DPS de exportação e ficam
  gravados só quando diferem do padrão. O `comExt` aceita só os códigos das
  enumerações dos dois XSD, sem os de "desconhecido", que o leiaute reserva ao
  compartilhamento municipal, e sem o `mdPrestacao` 5, que só o leiaute da
  produção restrita conhece. Veja
  [campos configuráveis da DPS](ISSUANCE.md#campos-configuráveis-da-dps).

Um `cTribMun` que a leitura dos parâmetros municipais de produção, guardada
pelo probe do operador, diz não parametrizado no município do perfil é
recusado com `NFSE_MUNICIPAL_CODE_UNKNOWN`, que aponta a atividade e diz o
código e a data da leitura (#815). Sem leitura do código, o perfil é salvo
como antes; a regra está em
[ISSUANCE.md](ISSUANCE.md#conferência-pelos-parâmetros-municipais).

A classificação IBS/CBS é o mínimo do grupo `IBSCBS` da DPS 1.01 (NT 005/2025):
`cIndOp` (Anexo VII), `CST` e `cClassTrib` (Anexo VI), os três juntos. A
plataforma escreve `finNFSe` 0 e `indDest` 0 (o destinatário é o tomador) e
não declara valores de IBS/CBS. Os códigos são decisão da contabilidade; os
exemplos do formulário (`100501`, `000`, `000001`) são os que o legado usou na
homologação de Campinas e não foram conferidos para cada regime.

A classificação continua opcional ao salvar o perfil, mas a emissão a exige
em qualquer canal quando o Ato Conjunto RFB/CGIBS 4/2026 torna o grupo
obrigatório para o fato gerador da nota; sem ela, o pedido é recusado com
`NFSE_ROUTE_PROFILE_INCOMPLETE` e `missing: ["ibsCbs"]`
([Grupo IBSCBS](ISSUANCE.md#grupo-ibscbs)). O formulário mostra, para o regime
escolhido, a competência a partir da qual a classificação é exigida, montada
da mesma tabela do servidor (`IBSCBS_RULES`). Como `dCompet` cai sempre no
mês da competência e as datas do Ato começam no dia 1º, a competência dá a
mesma resposta que o fato gerador.

O canal de Campinas (`campinas-adn`) exige a inscrição municipal, `cTribMun`,
NBS e IBS/CBS na atividade e uma série na faixa de integração, também antes
dessas datas ([canal de Campinas](ISSUANCE.md#canal-de-campinas)).

### Número inicial da DPS

Se a empresa já emitiu DPS com uma série fora da plataforma, o Id da DPS
(município, CNPJ, série e número) coincidiria com o de uma nota alheia. Por
isso, owner ou admin define o primeiro número de cada série do perfil em cada
ambiente (`nfseProfiles.setDpsStart`). A mudança só é aceita enquanto a
plataforma não reservou nenhum número daquela série e ambiente; depois,
`DPS_START_LOCKED`. Cada definição grava quem e quando em `dpsSequences` e
registra `company.nfse_dps_start_set` no histórico e na auditoria.

A alíquota de ISS não fica no perfil: ela vem por competência em cada pedido
de emissão. O ambiente também não: o perfil vale para a empresa e o gate de
ambiente pertence à emissão.

Leem o perfil os membros com acesso à empresa, pela mesma regra da página da
empresa. Criar e alterar exige owner ou admin, a mesma regra do cadastro e dos
certificados; os demais papéis veem o resumo somente leitura. A empresa de
demonstração não recebe perfil (`DEMONSTRATION_READ_ONLY`). Cada gravação
exige a versão atual (`NFSE_PROFILE_CHANGED` quando outra sessão salvou
antes), incrementa `version` e registra o evento no histórico da empresa e na
auditoria operacional. Salvar o mesmo conteúdo não cria versão nem evento. O
perfil sai com a empresa no
[encerramento da organização](RETENTION.md#encerramento-implementado-d01).

No console, o perfil fica na aba Fiscal da empresa (`?aba=fiscal`); o número
inicial da DPS é o passo seguinte da mesma aba, depois do perfil salvo.

## Onboarding

Escolha, empresa selecionada e dispensa de orientação persistem por organização.
No console, "Cadastrar minha empresa" grava o caminho manual e abre o
formulário de cadastro; a demonstração continua disponível depois da escolha.
Cada etapa mostra um status próprio: sem caminho escolhido, aguardando cadastro,
sem empresa liberada para quem não administra ou aguardando importação.
A criação manual preenche uma seleção inicialmente vazia. Trocar o caminho
não remove empresas; selecionar uma empresa ajusta o caminho à sua finalidade.
Versões impedem que uma aba antiga substitua uma escolha mais recente.

A demonstração usa o exemplo de CNPJ do manual da Receita e endereço sintético,
com identificação visual e cadastro somente para leitura. Nunca se converte
silenciosamente em empresa declarada, nem o inverso. Começa sem PFX. A etapa
de primeiro documento permanece `pending-import` até a empresa selecionada
ter um documento em sandbox, quando passa a `imported`; dispensar orientação
não conclui essa etapa.

Projetos e chaves pertencem à gestão de projetos e chaves. Provedor cadastral pertence a B08. O tema
verde e a tipografia Geist permanecem os mesmos. As provas e seus limites
ficam no registro da gestão de empresas.
