# Changelog

## Não publicado

Entradas novas entram como fragmentos em [changes/](changes/README.md) e chegam
aqui na publicação, por `bun run changelog:collect`.

- O DANFE ficou mais legível: rótulos em cinza e um pouco maiores, valores com
  respiro dentro dos campos, itens em corpo 6,5 com cabeçalho sombreado,
  linhas alternadas e divisórias claras, coluna CST/CFOP sem quebra do CFOP e
  a tabela de itens descendo até os dados adicionais. As marcas de situação
  (cancelada, denegada, sem valor fiscal) saem numa faixa com fundo e moldura
  vermelhos. Os quadros e campos da NT 2026.010 não mudam;
  `DANFE_GENERATOR_VERSION` passa a `"5"`, então os PDFs em cache são
  refeitos no próximo pedido.
- A conexão Stripe cuida dos endpoints sem `invoice_payment.paid` (#393). Quando
  faturas chegam sem o pagamento ligado e o endpoint nunca mandou o evento, o
  guia da conexão no console avisa para selecioná-lo no Stripe
  (`paymentLinkMissing` na conexão). Um reembolso total ou disputa perdida que
  chegou antes da ligação deixa de ficar `NO_ISSUANCE` para sempre: quando o
  `invoice_payment.paid` chega, ele segue a política da conexão.
- Um Checkout avulso que também gera fatura (`invoice_creation` ou Payment Link
  com fatura) deixa de emitir duas NFS-e (#390). Com as faturas ligadas na
  conexão, a nota sai do `invoice.paid` e o checkout fica `ignored` com
  `CHECKOUT_INVOICED`; com elas desligadas, o checkout emite. A decisão vem da
  própria sessão, em qualquer ordem de chegada. Duas cobranças com o mesmo
  PaymentIntent também não emitem duas vezes (`DUPLICATE_CHARGE`).
- A conexão Stripe fica mais firme em três pontos. O evento registrado já
  agenda a emissão ou o cancelamento na mesma transação, então uma resposta
  perdida ou um reenvio do Stripe não deixam mais a cobrança parada em
  `queued`, e o webhook responde sem esperar a emissão. Um reembolso total ou
  uma disputa perdida que chega antes da nota impede a emissão: a cobrança
  fica `ignored` com `CHARGE_REVERSED`, o reembolso com `ISSUANCE_STOPPED`, e
  liberar pelo console é recusado com `STRIPE_CHARGE_REVERSED`. Como o
  `invoice.paid` das APIs a partir de 2025-03-31 não traz o PaymentIntent, a
  conexão passa a tratar `invoice_payment.paid` (selecione-o no endpoint do
  Stripe) para que o reembolso de uma assinatura ache a nota. A documentação
  ganha o roteiro de teste local com o Stripe CLI.
- A exportação pode converter pela PTAX da data da fatura (#381). A regra de
  câmbio do perfil NFS-e ganha a data de referência (`reference`: `issue`,
  padrão, ou `invoice`); com a da fatura, o pedido de exportação traz
  `invoiceDate`, congelada no snapshot com a regra, e sem ela é recusado
  (`ISSUANCE_INVOICE_DATE_REQUIRED`); fora dessa regra, a data é recusada
  (`ISSUANCE_INVOICE_DATE_NOT_ALLOWED`). O console pede a "Data da fatura" no
  formulário de exportação e a traz de volta na correção de uma rejeitada; a
  emissão automática do Stripe usa a data da fatura do Stripe
  (`effective_at`, `finalized_at` ou `created`) e, no Checkout, a do
  pagamento. Snapshots anteriores convertem pela data da emissão e montam a
  mesma DPS. O contrato REST vai a 9.0.0: a emissão expõe `exchangeRule` (em
  moeda estrangeira) e `invoiceDate` (quando a regra a usa), e o SDK sobe para
  0.3.0, publicado no npm em 12/12/2026 (#659); o SDK 0.2.0 recusa com `INVALID_RESPONSE` toda
  emissão em moeda estrangeira, inclusive as antigas, e a página da lista que
  traz uma delas, e continua lendo a emissão em reais.
- A empresa escolhe no perfil NFS-e a regra de câmbio da exportação (#369):
  PTAX de venda ou de compra e valor em reais arredondado ou truncado; sem
  escolha, vale venda e half-up, como antes. A emissão congela a regra no
  aceite. Em `@freecorps/fiscal-nfse`, `fetchPtax` e `ptaxForReference`
  recebem o lado do boletim (`"sale"` ou `"purchase"`), `parsePtaxBulletins`
  e `convertToBrl` aceitam o lado e o arredondamento (`"half-up"` ou
  `"truncate"`) como argumento opcional, e `PtaxQuote` ganha `side`.
  `fetchPtaxSale` e `ptaxSaleForIssue` continuam, marcadas como obsoletas. Um
  boletim publicado sem a cotação pedida passa a falhar com
  `PTAX_RESPONSE_INVALID`, em vez de recuar para a cotação de outro dia.

- A mesma alíquota sai igual no console, no DANFE e no DANFSe (#311):
  `@freecorps/fiscal-core` ganha `formatRate(value, { absent })`, que tira
  zeros à direita até sobrarem duas casas e mantém as significativas
  (`"2.5000"` vira `2,50%`, `"2.0125"` vira `2,0125%`). O detalhe da emissão
  no console deixa de mostrar `2,5%`, e o DANFE deixa de imprimir zeros além
  de duas casas nas alíquotas (`pICMS`, `pIPI`, `pCBS`, `pIBSUF`, `pIBSMun`,
  `pIS` e `pAliqEfet`): `0.3600` vira `0,36%`. No DANFSe, a alíquota que não
  é decimal sai como veio, sem o `%` que antes era acrescentado, e um
  `pAliq*` vazio sai como `-` em vez de um `%` sozinho. Nos três, texto que
  não é decimal sai como veio, sem `%`.
- Duas recusas da REST ficam mais úteis (#314). A URL de webhook recusada no
  cadastro ou na edição (`POST` e `PATCH /v1/webhook-endpoints`: sem nome DNS
  público, com IP, porta alternativa, credenciais, parâmetros ou fragmento)
  continua `400 INVALID_REQUEST` e passa a trazer `error.field: "url"`, que o
  SDK expõe em `FreecorpsError.field`; o console mostra a recusa no campo
  "URL HTTPS". Um pedido cuja identidade canônica passa de 32 KiB, numa rota
  que reserva operação ou na reserva de importação, respondia
  `503 UNAVAILABLE` retentável e agora responde `400 INVALID_REQUEST`; com os
  limites atuais (corpo REST de 16 KiB e lote de 20 arquivos), isso não
  acontece na prática. O schema de erro do contrato não muda: `field` já era
  opcional.
- O console guarda em memória as alterações não salvas do cadastro da empresa
  e do perfil de emissão NFS-e (#31). Uma queda de conexão ainda desmonta os
  formulários para revalidar o acesso, mas o que foi digitado volta depois
  que o servidor confirma organização e empresa, com aviso e opção de
  descartar. Sair, trocar de organização ou perder o acesso descarta os
  rascunhos; senhas, certificados, chaves e segredos nunca entram neles. Uma
  versão salva por outra sessão durante a edição vira um conflito explícito,
  com comparação, "Manter minhas alterações" ou "Descartar as minhas", em vez
  de sobrescrever os campos.
- O convite para developer, operator ou viewer leva as empresas que a pessoa
  vai acessar (#32). O aceite revalida emissor e empresas na mesma transação
  que cria o membership, concede só as que ainda existem na organização e
  mostra o que foi concedido e o que ficou de fora. Owner e admin continuam
  com acesso a todas as empresas pelo papel, sem lista no convite. Convites
  sem empresas seguem válidos e avisam que o acesso depende de uma concessão.
  A lista de convites ganha a coluna **Empresas**.
- `@freecorps/freecorpsnfe-sdk` 0.2.0 (#149), aceita e publicada no npm em
  08/12/2026 (recibo em `docs/v1.0/evidence/149/2026-12-08`): cada recurso da API vira uma propriedade do cliente, com um
  método por operação, gerado do contrato por `bun run contracts:generate`
  (`packages/sdk/src/resources.ts`). `client.companies.list({ limit: 20 })`
  substitui
  `client.call("listCompanies", { path: {}, query: { limit: 20 }, body: {} })`:
  os parâmetros de path vêm por posição, query e body num objeto só e, por
  último, as opções `{ idempotencyKey, signal }` de `call`. Os downloads
  binários também ficam nos recursos (`client.documents.downloadOriginal`,
  `client.documents.downloadDanfe`, `client.issuances.downloadArtifact`). A
  mudança é aditiva: `call` e os métodos antigos continuam iguais, e os
  métodos novos têm a mesma validação, as mesmas retentativas e o mesmo prazo.
  O gate do SDK (#135) compara cada método por recurso, agora com a 0.2.0
  publicada, e uma versão acima da aceita sai privada do `sdk:build` até o
  aceite dela.
- `formatDecimal` sai de `@freecorps/fiscal-nfe/danfe` e de
  `@freecorps/fiscal-nfse/danfse` (#160): DANFE, DANFSe e console passam a
  usar uma só formatação, em `@freecorps/fiscal-core`, que ganha
  `formatDecimal(value, { minScale, absent })`, `splitIsoDateTime`,
  `formatIsoDateTime` e `formatIsoDate`. Quem chamava
  `formatDecimal(value, 3)` passa a chamar `formatDecimal(value, { minScale: 3 })`
  do fiscal-core; texto que não é decimal volta como veio, em vez de lançar
  `DECIMAL_INVALID`. As versões continuam 0.1.0 até a próxima publicação
  aceita; nela, fiscal-nfe e fiscal-nfse serão minor e dependem do
  fiscal-core novo, que sai antes deles. O DANFSe imprime como está no XML
  uma data fora do calendário (30/02), como o DANFE, e a data vazia sai com
  o traço "-" dos demais campos vazios.
- `@freecorps/fiscal-nfe` ganha o subcaminho `./distribution` (#164), com os
  mesmos `distribute`, `distributionRequest` e `parseDistribution` da entrada
  principal, sem carregar `xml-crypto`. A mudança é aditiva: a entrada
  principal continua reexportando tudo.
- O DANFSe de `@freecorps/fiscal-nfse/danfse` segue o modelo da NT
  SE/CGNFS-e nº 008 v1.02 (#243): página A4 única com os blocos do Anexo I,
  rótulos e formatos da norma, traço no campo vazio e QR para
  `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=`. Produção restrita
  imprime "NFS-e SEM VALIDADE JURÍDICA" no lugar de "SEM VALOR FISCAL", e o
  simulador ganha a marca d'água "SIMULADA". `DanfseData`, devolvido por
  `readNfseForDanfse`, muda de forma: a próxima versão do pacote será minor.
  As divergências da norma estão no README do pacote.
- O SDK ganha gate de compatibilidade (#135): `bun run sdk:compat`, em
  `ci:sdk`, compara a API TypeScript com as declarações da 0.1.0 publicada
  (`packages/sdk/published.json`) e exige versão acima da publicada para
  mudança aditiva e minor acima (0.2.0) para quebra ou contrato num major
  novo. Quem publica é o mantenedor, por entrega aceita.
- `processNfe` de `@freecorps/fiscal-nfe` aceita NF-e assinada até o último
  byte de `LIMITS.bytes` (#226). A releitura do documento com a referência
  assinada reaplicava o limite ao texto re-serializado, que pode ser maior que
  o arquivo, e o resultado saía `XML_TOO_LARGE` com assinatura e identidade
  conferidas. Uma falha de parsing agora descarta as outras etapas.
- `@freecorps/fiscal-nfe` perde o extrator antigo `parseNfe(string)`, com
  `MAX_XML_BYTES` e `FiscalXmlError`, e a dependência `fast-xml-parser`
  (#119). A 0.1.0 publicada não muda; a próxima versão do pacote será minor.
  Quem usava o extrator passa os bytes originais a `parseNfeModel` ou
  `processNfe`, como descreve o README do pacote. A action interna
  `xml:extract` também sai; a prova local da fundação chama `xml:validate`.
- O e-mail da plataforma pode passar pelo Ember Mail (freecorps/mail), com
  `@freecorps/mail-sdk` (`EMAIL_MODE=mail`, `MAIL_API_URL`, `MAIL_API_KEY`),
  que cuida da fila, dos eventos de entrega e das supressões; quem opera
  ainda escolhe o Email Sending da própria conta Cloudflare
  (`EMAIL_MODE=cloudflare`, agora com `CLOUDFLARE_EMAIL_ACCOUNT_ID`). O site
  da Freecorps passa a usar `mail`. As caixas `privacidade@`, `seguranca@`, `suporte@` e
  `operacao@nfe.freecorps.com.br` passam a ser lidas e respondidas no Ember
  Mail, com o mesmo ciclo de cinco anos. Saem a caixa do console
  (`/console/privacidade`, `/seguranca`, `/suporte`, `/operacao`), as tabelas
  `privacy*` e o Worker `freecorpsnfe-privacy-mail`. A ordem da troca está em
  `docs/operacao/email.md`.
- A captura de NF-e não para mais no primeiro cStat 999 ("Rejeição: Erro
  não catalogado") da Receita (#195): o 999 não aponta problema na consulta,
  então a captura repete a consulta depois de uma hora e do intervalo mínimo
  da empresa, sem mexer no ponto de leitura. Só o terceiro 999 seguido põe a
  captura em atenção com `SOURCE_999` e manda o alerta; qualquer outra
  resposta zera a contagem, e cada 999 conta como falha da fonte nos
  monitores.
- O SDK muda de nome no npm: `@freecorps/sdk` passa a ser
  `@freecorps/freecorpsnfe-sdk`, com o export `/webhooks`. A API não muda;
  troque o pacote e os imports. O npm não aceita maiúsculas, por isso o nome
  é todo em minúsculas. A 0.1.0 com o nome novo foi aceita e publicada em
  03/11/2026 (#73; recibo em `docs/v1.0/evidence/73/2026-11-03`), e
  `@freecorps/sdk` ficou marcado como obsoleto, apontando para o nome novo.
- Os seis workflows da captura fiscal viram um, **Fiscal capture**
  (`capture-fiscal.yml`, #57), com a operação escolhida em `operation`:
  `list`, que é o padrão, `alert_test`, `emergency_withdraw`, `unblock`,
  `halt` e `resume`. Mesmo environment, mesmas pessoas autorizadas e uma fila
  por operação. Como o formulário mostra todas as entradas, o runner recusa
  com `INPUT_UNEXPECTED` uma entrada que a operação não recebe: um id de
  empresa em `halt` não para todas as empresas. Runbook em
  [captura-fiscal.md](docs/operacao/captura-fiscal.md).
- Repositório público (#267): desde 03/11/2026 o código está em
  https://github.com/freecorps/freecorpsNFE, sem o histórico anterior, que
  fica num repositório arquivado e privado. Guias, landing e documentação
  deixam de dizer que o repositório é privado; `tests/publicSite.test.ts`
  recusa essa frase e o `Callout` de acesso nos guias.
- Termos de uso 1.2 (`termos-de-uso-2026-11-04`): o primeiro parágrafo da
  seção 5 e a seção 5A levam os planos pagos ao período por aniversário
  (ADR 0012). As cotas do Gratuito seguem o mês civil UTC, e as dos planos
  pagos, o mês da assinatura; os planos pagos são só por cartão, cobrados na
  contratação e renovados no aniversário dela. As organizações recebem o
  aviso da seção 11 e aceitam a 1.2 até 04/12/2026.
- Termos de uso 1.1 (`termos-de-uso-2026-11-02`): a seção 1 deixa de oferecer
  a importação de lotes NFS-e ABRASF, retirada na #142, e diz que as NFS-e já
  importadas continuam para leitura, download e exportação. As organizações
  recebem o aviso da seção 11 e aceitam a 1.1 até 02/12/2026.
- Importação de lotes NFS-e ABRASF retirada (#142): Campinas passou o Simples
  Nacional para o Emissor Nacional em 01/11/2026 (#199), e os sistemas
  municipais ABRASF estão sendo trocados pela NFS-e nacional. Desde
  02/11/2026, um XML ABRASF (`ListaNotaFiscal/Nfse/InfNfse`, #141) enviado
  pelo console, pela REST ou pelo SDK é recusado com
  `XML_NAMESPACE_UNSUPPORTED`; a importação aceita só NF-e modelo 55. As
  NFS-e já importadas ficam só para leitura: continuam na lista, na
  consulta, no download e na exportação, e reprocessar um arquivo ABRASF
  antigo responde `OPERATION_CONFLICT` (409). A consulta fiscal dessas notas
  (#142) não será feita. A emissão NFS-e no sandbox não muda. Landing,
  guias, painel e documentação deixam de oferecer a importação ABRASF.

- Pacotes no npm (#83): `@freecorps/sdk`, `@freecorps/fiscal-core`,
  `@freecorps/fiscal-nfe` e `@freecorps/fiscal-nfse` 0.1.0 publicados em
  01/11/2026, com os bytes do lote `08e85d8` aceitos por pacote, versão e
  hash e conferidos pela prova de instalação a partir do registry.
  `@freecorps/contracts` continua privado. `packages/contracts/published.json`
  registra o contrato 8.0.0 como publicado, e o gate de contrato passa a
  recusar mudança incompatível nesse major. Guias, landing e `SDK.md` deixam
  de mandar instalar o tarball.

- Aceite dos termos de uso no console (#586): a organização nova é criada com
  o aceite do proprietário, e uma versão nova é avisada no console e vale 30
  dias depois; sem aceite, a organização mantém leitura, exportação e pedidos
  de titulares, mas não cria comandos novos (`TERMS_OF_USE_REQUIRED`, 403
  `SCOPE_DENIED` na API). Cada aceite guarda pessoa, data, versão e SHA-256
  em `termsOfUseAcceptances`. Nenhuma versão está em vigor até a D06: nada é
  pedido nem cortado.

- Caixa de operação (#463) no fluxo da privacidade, em `/console/operacao`:
  `operacao@nfe.freecorps.com.br` recebe os alertas da captura fiscal no
  console, com operadores próprios em `FNFE_OPERATION_OPERATOR_EMAILS`, em vez
  de caixas pessoais. O workflow `capture-fiscal.yml`, operação `alert_test`, manda um e-mail de
  teste pelo mesmo envio dos alertas, sem alerta de empresa. Ativada em 28/10/2026,
  com a entrega comprovada pelo teste.

- Caixa de suporte (#519) no fluxo da privacidade, em `/console/suporte`:
  faltava um canal geral de ajuda atendido. Usa o Worker, a fila e o console
  da caixa de privacidade, com operadores próprios em
  `FNFE_SUPPORT_OPERATOR_EMAILS`. Ainda não ativada: faltam a regra de Email
  Routing, os operadores, o ensaio externo e as decisões de prazo e guarda.

- Canal de segurança (#266): `seguranca@nfe.freecorps.com.br` usa o
  Worker, a fila e o console da caixa de privacidade, em `/console/seguranca`,
  com operadores próprios em `FNFE_SECURITY_OPERATOR_EMAILS`. Primeira
  resposta em até 5 dias úteis. Em 21/10/2026, uma mensagem externa foi
  recebida, lida e respondida pelo console, e o canal entrou no `SECURITY.md`.

- Restauração D05: em 19/10/2026, depois da #259, `retentionRecovery:recover`
  rodou em `elated-possum-295` e `inspect` terminou sem prazo sem job. O
  roteiro de D05 passou sobre o backup real `2026-10-19T15-11-40Z`, com o token
  R2 somente leitura do custodiante e login real no destino. O ensaio de perda
  do host da #51 continua pendente.

- Atendimento a direitos D02: o substituto aceitou a função, em conversa
  presencial relatada pelo mantenedor em 19/10/2026. Faltam o canal
  `privacidade@` e um pedido sintético exercitado.

- Atendimento a direitos D02: correção de nome e e-mail e exclusão de conta
  passam a ter procedimento manual do operador em RIGHTS.md, com resposta em
  até 15 dias, conforme a decisão de 19/10/2026. O fluxo no produto fica para
  depois do lançamento.

- Landing alinhada à cobertura aceita da 1.0 (#85): a página anuncia só a
  importação de NF-e modelo 55 e de lotes NFS-e ABRASF, a emissão NFS-e no
  sandbox, sem validade fiscal, e os contratos de API, SDK e webhook. Saem as
  contagens de cobertura nacional, a nota autorizada, a produção nos exemplos
  (agora a reserva de importação no sandbox), o backup e o link aberto para o
  repositório privado. NFC-e, CT-e e MDF-e aparecem como previstos; captura e
  Stripe, como em construção. A licença lista as restrições a terceiros e a
  minuta em revisão. `tests/publicSite.test.ts` recusa essas promessas, e
  PUBLIC.md registra a decisão de 18/10/2026, que substitui a de 12/10.

- Backup externo D04 (#178): a custódia provisória do substituto sai do
  plano e o mantenedor passa a ser o segundo custodiante, ao lado do
  substituto. As cópias cifradas para a identidade antiga expiram em até 14 dias.

- Backup externo D04 (#218): o `snapshot` localiza os arquivos de storage
  pelo id, aceitando a extensão que o `convex export` deriva do `contentType`
  (`_storage/<id>.xml`, `.pdf`). Desde 09/10/2026, com os primeiros artefatos
  de emissão em `application/xml`, todo snapshot falhava com "Arquivo ausente
  no snapshot" e nenhuma cópia íntegra foi gerada.
- Emissão NFS-e em Campinas (#197): o optante do Simples sem retenção deixa de
  informar a alíquota de ISS também no canal `campinas-adn`, como na Sefin
  Nacional (E0625). Pedido com `issRate` nesse caso passa a ser recusado com
  `ISSUANCE_ISS_RATE_NOT_ALLOWED`, e a DPS sai sem `pAliq`. Na homologação da
  IMA, em 09/10/2026, `pAliq` 2.00 sem retenção voltou com L0006 e com
  retenção, com L0009. Não optante e retenção continuam exigindo `issRate`. O
  console esconde o campo de alíquota nesse caso.
- Emissão NFS-e validada no XSD oficial (contrato 5.0.0, #195 e #197): o
  pacote `@freecorps/fiscal-nfse` incorpora os esquemas v1.01-20260209 do
  Portal NFS-e e confere cada DPS e pedido de cancelamento antes de assinar,
  rejeitando localmente com `DPS_SCHEMA_INVALID`/`EVENT_SCHEMA_INVALID`, sem
  transmitir. Corrige as duas causas da rejeição L9999 da primeira DPS real
  (09/10/2026): `verAplic` passa a `freecorpsNFE/1` (máximo 20) e o tomador
  no exterior exige código postal, estado, logradouro, número e bairro
  (`ISSUANCE_FIELD_INVALID` com `field`), obrigatórios também no contrato
  público e no SDK. A DPS de Campinas deixa de levar `dest` e `cLocIncid`, põe
  `pAliq` depois de `tpRetISSQN` com 2 casas, e o cancelamento deixa de levar
  `nPedRegEvento`, como manda o XSD. Alíquota com 3ª ou 4ª casa diferente de
  zero passa a ser recusada. O console nomeia o destino de Campinas.

- Emissão NFS-e em sandbox pela API pública (contrato 4.0.0): `POST /v1/issuances`
  e `POST /v1/issuances/{id}/cancellation` com `Idempotency-Key`, consulta,
  lista e download dos XML e do PDF do DANFSe preservados, escopos `documents:issue` e
  `documents:cancel`, webhooks `issuance.authorized`, `issuance.rejected`,
  `issuance.cancelled` e `issuance.cancellation_rejected`, códigos de erro da
  emissão com `error.field`, e `downloadIssuanceArtifact` no SDK. Transporte
  simulado, sem validade fiscal; produção continua atrás do gate por empresa.
- Emissão NFS-e: o gate de produção passa a ser conferido depois do acesso
  do chamador, sem revelar o seu estado a quem não pode emitir; operações
  `documents.issue` e `documents.cancel` gravadas com `documents:import` antes
  da #206 exigem `documents:issue` ou `documents:cancel` em
  `/v1/operations`, no console e no executor. Projetos com concessão só de
  `documents:import` precisam receber os escopos de emissão.

- Guarda após o encerramento, D01: cada tabela tem classe de retenção
  conferida no typecheck. Documentos, originais, operações, auditoria e
  registros comerciais de uma organização encerrada saem juntos em
  1º/01 do sexto ano seguinte ao encerramento, salvo retenção legal
  registrada pelo operador. Prazo contado do encerramento, e não de cada
  fato, aceito pelo mantenedor em 19/10/2026.
- Roteiro da prova fiscal da #50 executável de ponta a ponta: o plano exige
  SHA, alvo, serviço, ambiente fiscal, autorização, janela e orçamento; o
  runner valida o PFX offline, publica o SHA no alvo dedicado com transporte
  desligado e gera recibo público por lista fechada de campos. Nenhuma
  consulta fiscal foi executada.
- Guia público de contrato com ambientes, paginação por rota, envelope e
  códigos de erro, eventos e headers de webhook, disponibilidade do XML e
  limites da captura, derivados de `packages/contracts`. Cobertura passa a
  citar consultas auxiliares e exportação; painel deixa de anunciar como
  futuras entregas já disponíveis.
- Backup externo D04: cópia cifrada com age de banco e storage em R2 a cada
  12 horas, com monitor em outro runner, alerta por issue e ensaio de perda
  do host. Falta configurar bucket, tokens e custodiantes.
- API REST pública em `https://api.nfe.freecorps.com.br`, servida pelo Worker.
  O backend registra chave ou membro, IP e hora de cada acesso por 184 dias.
- Landing redesenhada e site público reescrito como componentes React
  pré-renderizados no build (`apps/console/src/site`), com Geist, modo escuro,
  movimento só em CSS e sequência de importação derivada do contrato. O gerador
  de HTML em `scripts/lib/public-site*.mjs` foi removido.
- Landing e guias estáticos da plataforma, com referência REST derivada do
  contrato, quickstart e limites explícitos. Protótipos ficam restritos ao
  desenvolvimento; indexação e lançamento dependem de aceite.

- Guias, contratos e critérios de aceite podem ser lidos sem PRs, issues ou
  histórico Git. Índices por capacidade apontam documentação e evidências locais;
  recibos antigos mantêm sua proveniência e seus limites.
- A decisão inicial Apache-2.0 foi substituída pela Licença de Código Disponível
  Freecorps 1.0 para plataforma e motor, com SDK cliente e contratos externos
  selecionados em MIT. Licenças de terceiros e direitos anteriores preservados.
- Termos de contribuição com aceite expresso e regras de uso interno, prestação
  de serviços, forks de colaboração, código correspondente e oferta concorrente.
- Avisos de runtime nos tarballs, inventário do lock e verificação de conteúdo,
  exports e instalação independente. Pacotes continuam privados.
- A prova dos tarballs empacota cada pacote pelo campo `files` do manifesto e
  recusa NF-e assinada, certificados e cópias de fixtures ou PEM versionados,
  mesmo dentro de `dist/`. Pacotes continuam privados.
- Distribuição externa de fiscal-nfe bloqueada pela permissão dos schemas
  incorporados. Datasets oficiais e corpus interno excluídos dos tarballs.
- O CI chama diretamente, sem sessão, toda função pública do Convex da
  plataforma, inclusive de módulos novos, e reprova a que responder sem estar
  declarada como pública.

As versões `0.1.0` nos pacotes identificam candidatos internos, não releases
npm. A versão do contrato OpenAPI é independente da versão dos pacotes.
Entregas anteriores e cobertura estão em [docs/README.md](docs/README.md) e
[evidências](docs/v1.0/EVIDENCE.md); este changelog não reclassifica essas
entregas como produto fiscal homologado.
