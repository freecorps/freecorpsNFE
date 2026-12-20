# Documentação

Índice por tarefa da plataforma atual (`apps/console` e `platform/convex`).
Cada regra e procedimento tem uma referência principal; os demais documentos
apontam para ela. O [AGENTS.md](../AGENTS.md) resume as regras críticas para
agentes e aponta para as referências abaixo.

## Onde fica cada tipo de documento

| Pasta                                  | Responde                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------- |
| [`plataforma/`](plataforma/)           | Contrato atual de cada domínio e arquitetura do backend                                 |
| [`desenvolvimento/`](desenvolvimento/) | Regras do console, CI, lint e validação no navegador                                    |
| [`operacao/`](operacao/)               | Publicação, ambientes, backup, restauração e instalação própria                         |
| [`adr/`](adr/)                         | Decisões; mudança posterior entra em "Situação" datada, sem reescrever a decisão        |
| [`v1.0/`](v1.0/)                       | Contrato REST gerado, aceite, evidências e material de lançamento                       |
| [`termos/`](termos/)                   | Termos da captura, termos de uso e política, com versão e hash, e o rascunho da captura |

O status de uma ADR mora só no cabeçalho dela; os outros documentos linkam a
ADR sem repeti-lo (prova: `scripts/repo/adr-status.test.ts` › "keeps every ADR
status in its header and nowhere else").

O estado tem uma fonte por pergunta. [ACCEPTANCE.md](v1.0/ACCEPTANCE.md)
mantém as capacidades com seus limites, os critérios de aceite e as lacunas
que bloqueiam o aceite, cada uma com sua condição de saída e issue;
[EVIDENCE.md](v1.0/EVIDENCE.md) cataloga os recibos e explica como registrar
uma execução. O andamento, as próximas ações e o aceite ficam na issue de cada entrega,
conforme a [ADR 0011](adr/0011-entregas-graduais.md). Não há lançamento
global da plataforma 1.0; `docs/v1.0` conserva seu nome e os contratos técnicos. Recibos
conservam SHA, data, ambiente e limites e não são atribuídos ao HEAD.

As referências `#NNN` escritas nos documentos até 03/11/2026 são issues e PRs
do repositório arquivado, `freecorps/freecorpsNFE-arquivo`, que é privado; as
issues que continuavam abertas foram recriadas aqui com números novos, e cada
uma cita o número antigo na primeira linha.

## Fluxo de desenvolvimento

### 1. Preparar o ambiente

Pré-requisitos e início rápido no [README principal](../README.md#quer-contribuir-leia-isto-antes).
[worktrees.md](worktrees.md) é a referência para criar, preparar, iniciar e
limpar ambientes locais, com portas, crons e contas de teste. `bun run help`
lista cada script e cada roteiro rodado pelo caminho, com a aplicação e o
ambiente que ele atinge.

### 2. Localizar o domínio

A visão geral está em [ARQUITETURA.md](ARQUITETURA.md); responsabilidades e
fronteiras do backend, em [arquitetura-backend.md](plataforma/arquitetura-backend.md);
o mapa de pastas, em [ARQUITETURA.md](ARQUITETURA.md#mapa-do-repositório).

| Domínio                               | Contrato                                                                                                         | Código principal                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Organizações e membros                | [ORGANIZATIONS.md](plataforma/ORGANIZATIONS.md)                                                                  | `platform/convex/organizations.ts`, `lib/organizationAccess.ts`           |
| Empresas e concessões                 | [COMPANIES.md](plataforma/COMPANIES.md)                                                                          | `platform/convex/companies.ts`, `lib/companyAccess.ts`                    |
| Projetos e API keys                   | [PROJECTS.md](plataforma/PROJECTS.md)                                                                            | `platform/convex/projects.ts`, `keys.ts`, `lib/projectAccess.ts`          |
| Importação de XML                     | [IMPORTS.md](plataforma/IMPORTS.md)                                                                              | `platform/convex/imports.ts`, `import*.ts`, `packages/fiscal-nfe`         |
| Esquemas XML da NF-e                  | [NFE-SCHEMAS.md](plataforma/NFE-SCHEMAS.md)                                                                      | `packages/fiscal-nfe/schemas/`, `scripts/fiscal/sync-nfe-schemas.py`      |
| Esquemas XML e leitura do CT-e        | [CTE-SCHEMAS.md](plataforma/CTE-SCHEMAS.md)                                                                      | `packages/fiscal-nfe/src/cte/`, `scripts/fiscal/sync-cte-schemas.py`      |
| Documentos e downloads                | [DOCUMENTS.md](plataforma/DOCUMENTS.md)                                                                          | `platform/convex/documents.ts`, `document*.ts`                            |
| DANFE da NF-e (gerador)               | [DANFE.md](plataforma/DANFE.md)                                                                                  | `packages/fiscal-nfe/src/danfe*`                                          |
| Emissão NF-e 55 (núcleo)              | [NFE-ISSUANCE.md](plataforma/NFE-ISSUANCE.md)                                                                    | `packages/fiscal-nfe/src/issuance*`                                       |
| Operações assíncronas                 | [OPERATIONS.md](plataforma/OPERATIONS.md)                                                                        | `platform/convex/operations.ts`, `operation*.ts`                          |
| Certificados e captura NF-e           | [CERTIFICATES.md](plataforma/CERTIFICATES.md) e [CAPTURE.md](plataforma/CAPTURE.md)                              | `platform/convex/certificate*.ts`, `capture*.ts`                          |
| Webhooks                              | [WEBHOOKS.md](plataforma/WEBHOOKS.md)                                                                            | `platform/convex/webhook*.ts`, `lib/webhook*.ts`                          |
| Emissão NFS-e                         | [ISSUANCE.md](plataforma/ISSUANCE.md)                                                                            | `platform/convex/issuance*.ts`, `nfseProfiles.ts`, `packages/fiscal-nfse` |
| Conexão Stripe                        | [STRIPE.md](plataforma/STRIPE.md)                                                                                | `platform/convex/stripe*.ts`                                              |
| Cobrança das assinaturas              | [BILLING.md](plataforma/BILLING.md)                                                                              | `platform/convex/billing*.ts`, `plans.ts`, `lib/billing*.ts`              |
| Municípios, NCM, CFOP, IBS/CBS e CNPJ | [REFERENCES.md](plataforma/REFERENCES.md) e [REGISTRY.md](plataforma/REGISTRY.md)                                | `platform/convex/reference*.ts`, `registry*.ts`                           |
| Consumo e cotas                       | [USAGE.md](plataforma/USAGE.md)                                                                                  | `platform/convex/usage.ts`, `lib/usage*.ts`                               |
| Auditoria e monitores                 | [OBSERVABILITY.md](plataforma/OBSERVABILITY.md)                                                                  | `platform/convex/observability.ts`, `lib/operational*.ts`                 |
| Exportação e retenção                 | [EXPORTS.md](plataforma/EXPORTS.md), [RETENTION.md](plataforma/RETENTION.md) e [RIGHTS.md](plataforma/RIGHTS.md) | `platform/convex/export*.ts`, `lib/retentionClasses.ts`                   |
| E-mail de contas                      | [ACCOUNT-EMAIL.md](plataforma/ACCOUNT-EMAIL.md)                                                                  | `platform/convex/mail.ts`, `lib/accountMail.ts`                           |
| Caixas de e-mail e envio              | [Ember Mail](operacao/email.md): privacidade, segurança, suporte e operação; [RIGHTS.md](plataforma/RIGHTS.md)   | `lib/accountMail.ts` (`@freecorps/mail-sdk`); caixas no Ember Mail        |
| API REST e SDK                        | [SDK.md](v1.0/SDK.md), [API-REFERENCE.md](v1.0/API-REFERENCE.md) e [OpenAPI](v1.0/openapi.json)                  | `packages/contracts`, `packages/sdk`, `platform/convex/*Rest.ts`          |
| Console                               | [frontend.md](desenvolvimento/frontend.md) e [DESIGN.md](../DESIGN.md)                                           | `apps/console/src/` (rotas em `routes.tsx`)                               |
| Site e guias públicos                 | [PUBLIC.md](plataforma/PUBLIC.md)                                                                                | `apps/console/src/site/`, `apps/docs/`                                    |

A [proposta de planos da plataforma](plataforma/PLATFORM-PLAN-PROPOSAL.md)
reúne Sandbox sem custo, Essencial, Intermediário, Grande e Personalizado, com
mensalidade, cotas e regras comerciais, sem implantação obrigatória. A [análise de custos](plataforma/PLATFORM-COSTS.md)
compara as assinaturas e o efeito da guarda e dos backups, retira as franquias
anteriores e define condições de capacidade para a #429. Não é oferta vigente.
A [comparação de mercado](plataforma/PLATFORM-MARKET-COMPARISON.md) confronta
a proposta com Focus NFe, Espião, NFE.io e Qive, distingue os escopos e
define metas de custo para redesenhar a entrada paga.

### 3. Entender as regras

| Regra                                    | Referência principal                                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Autorização e escopos                    | Contrato do domínio, `platform/convex/lib/*Access.ts` e [provas](plataforma/arquitetura-backend.md#camadas-e-organização-dos-arquivos)    |
| Valores fiscais em decimal exato (texto) | [fiscal-core](../packages/fiscal-core/README.md)                                                                                          |
| Idempotência e deduplicação              | [OPERATIONS.md](plataforma/OPERATIONS.md), [IMPORTS.md](plataforma/IMPORTS.md) e [WEBHOOKS.md](plataforma/WEBHOOKS.md)                    |
| Ambientes e gate de produção fiscal      | [ADR 0013](adr/0013-emissao-fiscal-no-site.md), [ISSUANCE.md](plataforma/ISSUANCE.md) e [deploy-producao.md](operacao/deploy-producao.md) |
| Documentos fiscais além da NF-e 55       | [ADR 0015](adr/0015-documentos-fiscais-alem-da-nfe-55.md) e [IMPORTS.md](plataforma/IMPORTS.md)                                           |
| Emissão de NF-e 55                       | [ADR 0016](adr/0016-primeira-emissao-nfe-55.md)                                                                                           |
| Provedor de Assinatura e Autorização     | [ADR 0017](adr/0017-provedor-de-assinatura-e-autorizacao.md)                                                                              |
| Captura de NFS-e no site                 | [ADR 0018](adr/0018-captura-nfse-no-site.md) e [ISSUANCE.md](plataforma/ISSUANCE.md#distribuição-do-adn)                                  |
| Split payment                            | [ADR 0019](adr/0019-split-payment-so-leitura.md) e [NFE-SCHEMAS.md](plataforma/NFE-SCHEMAS.md#vinculação-pagamento-110300)                |
| Guarda de dados                          | [ADR 0014](adr/0014-guarda-so-com-a-conta-ativa.md) e [RETENTION.md](plataforma/RETENTION.md)                                             |
| Termos e privacidade                     | [termos/](termos/README.md), [PRIVACY-DRAFT.md](v1.0/PRIVACY-DRAFT.md) e [TERMS-DRAFT.md](v1.0/TERMS-DRAFT.md)                            |
| Visual do console e do site              | [DESIGN.md](../DESIGN.md) e [frontend.md](desenvolvimento/frontend.md)                                                                    |
| Período das assinaturas e cotas pagas    | [ADR 0012](adr/0012-periodo-por-aniversario.md) e [BILLING.md](plataforma/BILLING.md)                                                     |
| Decisões em aberto e expansões           | [ARQUITETURA.md](ARQUITETURA.md#decisões-em-aberto-e-expansões)                                                                           |
| Convex                                   | `platform/convex/_generated/ai/guidelines.md`                                                                                             |

O [AGENTS.md](../AGENTS.md) repete de propósito as cinco regras que não se
pode perder, em forma resumida; o detalhe fica na referência principal.

### 4. Implementar

Convenções de código em [AGENTS.md](../AGENTS.md#convenções-e-gosto). Uma
mudança de contrato REST começa em `packages/contracts`; `openapi.json` e
`API-REFERENCE.md` saem de `bun run contracts:generate` ([SDK.md](v1.0/SDK.md);
prova: `scripts/contracts/contract-drift.test.ts` › "rejects a hand-edited or
missing derived file while the contract is unchanged"), e o build do console
copia o contrato, o SDK.md e os exemplos para `/developer/`. Atualize o
contrato do domínio na mesma PR que muda o comportamento.

### 5. Validar

A escolha dos checks está em [AGENTS.md](../AGENTS.md#verificando) e em
[CONTRIBUTING.md](../CONTRIBUTING.md). O que cada job confere, os runners e o
custo estão em [ci.md](desenvolvimento/ci.md). O que testar, em que camada e
como provar uma correção está em [testes.md](desenvolvimento/testes.md).
Jornadas no navegador seguem [navegador.md](desenvolvimento/navegador.md).

### 6. Publicar e operar

| Tarefa                                             | Procedimento                                                                                                                    |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Produção (push na `main`)                          | [deploy-producao.md](operacao/deploy-producao.md)                                                                               |
| Ambiente de validação                              | [deploy-validacao.md](operacao/deploy-validacao.md) e [validacao.md](operacao/validacao.md)                                     |
| Emissão NFS-e: restrita e fiscal                   | [emissao-nfse.md](operacao/emissao-nfse.md)                                                                                     |
| Emissão NF-e: homologação da SEFAZ                 | [emissao-nfe-homologacao.md](operacao/emissao-nfe-homologacao.md)                                                               |
| Captura fiscal no site: ligar e desligar           | [captura-fiscal.md](operacao/captura-fiscal.md)                                                                                 |
| Backup e restauração                               | [backup.md](operacao/backup.md) e [restauracao.md](operacao/restauracao.md)                                                     |
| Erro inesperado, site fora do ar e deploy vermelho | [monitoramento.md](operacao/monitoramento.md)                                                                                   |
| Provas periódicas: dono, prazo e recibo            | [recibos.md](operacao/recibos.md)                                                                                               |
| Arquivo econômico e reativação                     | [arquivo-economico.md](operacao/arquivo-economico.md)                                                                           |
| Expurgo dos encerrados sob D01                     | [expurgo-encerrados.md](operacao/expurgo-encerrados.md)                                                                         |
| Migrações de dados                                 | [migracoes.md](operacao/migracoes.md)                                                                                           |
| Compactação dos documentos (registro)              | [compactacao-documentos.md](operacao/compactacao-documentos.md)                                                                 |
| Camada fria dos documentos (ADR 0010)              | [camada-fria.md](operacao/camada-fria.md)                                                                                       |
| Instalação própria                                 | [instalacao-propria.md](operacao/instalacao-propria.md)                                                                         |
| Release, licenças e distribuição                   | [release.md](operacao/release.md) e [LICENSING.md](../LICENSING.md)                                                             |
| Minutas sobre SDK MIT e Freecorps 1.0              | Análise preparatória e recomendações aos sócios                                                                                 |
| Fontes IBGE, NCM, CFOP, IBS/CBS e OpenCNPJ         | [Fundamento, atribuição e limites](licenses/DATA-SOURCES.md)                                                                    |
| Dados pessoais na consulta CNPJ                    | [Avaliação de legítimo interesse](licenses/CNPJ-LEGITIMATE-INTEREST.md)                                                         |
| Evidências e seu armazenamento                     | [EVIDENCE.md](v1.0/EVIDENCE.md) e [EVIDENCE-STORAGE.md](v1.0/EVIDENCE-STORAGE.md)                                               |
| Divulgação por entrega e piloto                    | [LAUNCH.md](v1.0/LAUNCH.md), [RELEASE-NOTES.md](v1.0/RELEASE-NOTES.md), [releases/](v1.0/releases/) e [PILOT.md](v1.0/PILOT.md) |

## Histórico e legado

O planejamento da 1.0, a transição do serviço anterior e a documentação do
backoffice Clerk e do motor de emissão legado, retirados na #345, ficam no
repositório arquivado, privado, e não estão neste repositório.

## Manter a organização

Antes de acrescentar um Markdown permanente, identifique o público, a pergunta
respondida e o documento existente que poderia recebê-lo; crie outro arquivo
só quando houver responsabilidade própria. Mudança de comportamento atualiza a
referência atual na mesma PR; andamento vai para a issue; uma execução vai para
o recibo, apontado no índice de evidências. A matriz de aceite só muda quando
a execução altera uma capacidade, um limite, um critério, uma lacuna ou uma
condição de saída. Não crie documentos de status paralelos. Esses acordos são
convenção, sem verificação; o link relativo para arquivo ou âncora que não
existe reprova (prova: `scripts/repo/doc-links.test.ts` › "keeps every
relative link in the documentation pointing at something that exists").

### Regra com prova citada

Uma regra estrutural do [AGENTS.md](../AGENTS.md), deste índice ou da
[arquitetura do backend](plataforma/arquitetura-backend.md) diz o que a
garante. Ela traz uma destas marcas, no fim da frase ou abrindo o parágrafo
que ela cobre:

- `prova:` seguido do arquivo de teste, em código, e de `›` com o título exato
  do `it`, `test` ou `describe` entre aspas;
- `prova:` seguido da regra de lint, em código, como
  `freecorps/no-float-fiscal-values` ou `import/no-cycle`, com link opcional
  para [lint.md](desenvolvimento/lint.md);
- "convenção, sem verificação", quando nenhum teste ou lint a confere.

`scripts/repo/docs-claims.test.ts` reprova marca para arquivo ou título de teste
que não existe ou só roda com `.skip` ou `.todo`, regra que não está no plugin
`freecorps` ou na configuração do lint e regra do plugin sem linha ou sem seção
em `lint.md`, ou o contrário. Fora dos documentos de entrada a marca é
opcional, mas a que existe passa pela mesma conferência, em todo Markdown
versionado. Renomear ou apagar um teste citado pede a mesma mudança no
documento; uma regra sem prova nem marca é achado de revisão.
