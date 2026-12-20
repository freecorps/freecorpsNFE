# Emissão NFS-e fiscal no site hospedado

Data: 06/12/2026 · Status: **Aceita** pelo dono do projeto em 06/12/2026.
Substitui as emendas de 21/10/2026 da
[ADR 0004, §8](0004-motor-de-emissao-nfse.md#8-ambientes-e-gates), que
punham a emissão real num deployment Convex separado. O resto da ADR 0004
continua valendo.

## Contexto

A ADR 0004 decidiu, em 21/10/2026, que a produção fiscal da emissão ficaria
num deployment próprio, com console e API em domínios próprios, e que o gate
de cada empresa só mudaria por workflow do GitHub aprovado por outra pessoa.
Até 06/12/2026 esse deployment não existiu: `deploy/issuance-production.json`
continua com `deployment: null`, e a primeira nota real (#6) não saiu.

Para o cliente, o modelo pede uma conta nova em outro endereço, o cadastro de
novo da empresa, do perfil fiscal e do certificado, e um pedido à Freecorps
para ligar o gate. O mesmo site já atende `sandbox` e `production` desde a
[ADR 0007](0007-captura-fiscal-no-site.md): chaves e concessões têm ambiente,
o console tem o seletor de modo, e a captura de NF-e em produção é liberada
pela própria empresa. A emissão é o único fluxo fiscal que ficou fora desse
modelo.

## Decisão

### 1. A emissão real acontece no site, no ambiente `production`

O site hospedado (`api.nfe.freecorps.com.br` e o console) passa a emitir
NFS-e real no ambiente `production`, no mesmo deployment do sandbox. O
ambiente vem do pedido, como na captura
([ADR 0007, §1](0007-captura-fiscal-no-site.md#1-dois-ambientes-no-mesmo-deployment)):

- **API.** O ambiente da chave. Uma chave de `sandbox` nunca emite, cancela
  nem consulta em `production`.
- **Console.** O seletor de modo. O modo de produção tem marcação visual
  permanente, e a tela de emissão diz que a nota tem validade fiscal antes de
  enviar.
- **Servidor.** O ambiente chega como argumento validado e é conferido
  contra a empresa antes de reservar número, montar a DPS ou pedir o
  certificado.

A empresa, o perfil NFS-e, a numeração e o certificado A1 são os mesmos dos
dois ambientes: ninguém recadastra nada para emitir em produção. Notas,
operações, webhooks e uso de `sandbox` nunca aparecem em `production`, e o
inverso também não.

### 2. Liberação pela própria empresa, no console

`production` emite só para uma empresa com a **emissão fiscal liberada**.

- **Liberar** é autoatendimento: o Proprietário ou o Administrador da
  organização, com acesso à empresa, ativa a emissão fiscal no console, com
  confirmação explícita de que as notas terão validade fiscal. O servidor
  exige empresa declarada (não demonstração) de organização aberta, plano
  ativo, certificado A1 ativo e válido da própria empresa com o mesmo CNPJ,
  perfil NFS-e completo para a rota de produção e o aceite da versão vigente
  dos termos da emissão.
- **Desligar** pela empresa também é no console, a qualquer momento.
- **Auditoria.** Toda mudança grava um evento só de acréscimo: quem, quando,
  a versão dos termos aceita, o estado anterior e o novo. O evento aparece na
  auditoria da organização.
- **A Freecorps** retira a emissão de uma empresa por um workflow de
  emergência, sem aprovação, restrito à lista de pessoas autorizadas; a
  retirada também bloqueia a empresa de liberar de novo até outro workflow
  desfazer o bloqueio, sem liberar nada.
- **Corte geral.** A emissão fiscal só existe no deployment com
  `FNFE_ISSUANCE_FISCAL=enabled`. Sem esse valor, nenhuma empresa libera, e as
  liberadas valem como retiradas. A variável só fecha; sozinha, nunca libera
  uma empresa.

Nenhuma chave de API, função pública fora da liberação do console ou membro
sem papel de gestão muda a liberação.

### 3. Efeito da liberação

O efeito do gate da ADR 0004 continua, com a liberação no lugar da lista de
empresas do deployment:

- **Retirada ou corte** barra notas novas e o reenvio depois de uma consulta
  conclusiva de que a DPS não existe.
- **Cancelar** nota autorizada e **reconciliar** emissão incerta (consulta,
  nunca reenvio) continuam depois da retirada, para a empresa não ficar com
  nota sem desfecho. Só o corte geral e a retirada pela Freecorps também os
  param, como a saída da lista fazia.
- **Verificação de transporte** (mTLS e adesão) e a verificação de uma nota
  autorizada só leem e seguem disponíveis para a empresa liberada.

### 4. O que permanece

- A rota, os leiautes, o canal de Campinas recusado em produção e os
  critérios da [ADR 0004](0004-motor-de-emissao-nfse.md).
- A produção restrita da Sefin continua no sandbox, por empresa, sob
  `FNFE_NFSE_SANDBOX_TRANSPORT` e `FNFE_NFSE_RESTRICTED_COMPANIES`.
- O CI, os smokes e as provas automáticas usam só `sandbox`.
- `FISCAL_ENV` e `FNFE_CRONS` não mudam: a emissão tem chave própria
  (`FNFE_ISSUANCE_FISCAL`), como a captura tem `FNFE_CAPTURE_FISCAL`.

## O que muda no código e nos documentos

Levantamento de 06/12/2026 de tudo o que pressupõe o deployment separado.
Cada item muda na fase que o implementa.

**Perfil e gate (`platform/convex`)**

- `environment.ts` e `lib/issuanceProduction.ts`: `issuanceEnv`,
  `productionCompanies`, `FNFE_ISSUANCE_ENV`, `FNFE_NFSE_PRODUCTION_COMPANIES`
  e a lista de variáveis proibidas saem; entra `FNFE_ISSUANCE_FISCAL`.
- `issuance.ts` (`requireProductionGate`, `setProductionGate`),
  `lib/issuanceCore.ts` (`productionTransportAllowed`,
  `productionResendAllowed`), `issuanceConsole.ts` (`context`),
  `certificateUse.ts` (política do certificado e do probe) e
  `issuanceProbe.ts`: passam a ler a liberação da empresa.
- `deployment.ts` e `http.ts`: `fiscalProduction` e o `issuanceEnv` do
  `/health` saem ou passam a dizer se o corte geral está aberto.
- `lib/issuanceSchema.ts`: `issuanceGates` e `issuanceGateEvents` dão lugar
  à liberação e ao seu histórico. O histórico existente fica pela retenção de
  `lib/retentionClasses.ts`; `companies.ts`, `fiscalGuard.ts`,
  `organizationClosure.ts`, `sandboxClosure.ts`, `lib/companyAccess.ts` e
  `lib/coldArchiveReferences.ts` acompanham as tabelas novas.
- `lib/planCore.ts`: o plano ativo vira condição de liberar, além da de usar
  o certificado.
- Testes que fixam o modelo antigo: `lib/issuanceProduction*.test.ts`,
  `lib/issuanceGate.test.ts`, `environmentIsolation.test.ts`,
  `installation.test.ts`, `issuanceAccess.test.ts`, `issuanceRest.test.ts`,
  `closure*.test.ts`, `hostedReadProof.test.ts`, `moduleLayers.test.ts` e
  `tests/helpers/issuanceProduction.ts`.

**Console (`apps/console`)**

- `issuances.tsx`, `issuance-form.tsx` e `issuance-production.tsx`: a
  emissão passa a seguir o seletor de modo, com a liberação e o aviso de
  validade fiscal; `dev/component-reference.tsx` acompanha. Feito na fase 3:
  `issuance-release.tsx` traz a liberação para dentro de Emissão NFS-e em
  Produção, `deployment.environments` oferece Produção a quem ativa, e
  `fiscalProduction` sai de `deployment.current`.

**Deploy, backup e CI**

- Saem `deploy/issuance-production.json`, `deploy-issuance-production.yml`,
  `nfse-gate-enable.yml`, `scripts/deploy/deploy-issuance-production.mjs`,
  `scripts/lib/issuance-release.mjs` e seus testes.
- `nfse-gate-emergency.yml` e `nfse-production-probe.yml` passam a apontar o
  site; `scripts/deploy/issuance-gate.mjs` e `scripts/lib/issuance-gate.mjs`
  acompanham. Feito na fase 3 como um workflow só, `nfse-fiscal.yml`
  (`probe`, `verify_issued`, `emergency_withdraw` e `unblock`), no molde do
  `capture-fiscal.yml`, com o runner `scripts/deploy/nfse-fiscal.mjs` e as
  verificações em `scripts/lib/nfse-fiscal.mjs`.
- `offsite-backup.yml` e `scripts/lib/offsite-backup.mjs`: o alvo
  `issuance` e o environment `offsite-backup-issuance` saem; o backup do site
  passa a cobrir as notas reais.
- `scripts/lib/platform-release.mjs`, `scripts/lib/hosted-read-proof.mjs`,
  `deploy/receipts.json` e `.github/workflows/ci.yml` deixam de conferir o
  plano do segundo alvo.
- `deploy/issuance-gate.json` (pessoas autorizadas) e
  `scripts/lib/issuance-gate.mjs` também servem a captura
  (`scripts/deploy/capture-release.test.ts`): ficam, sem as entradas do
  segundo alvo.
- Testes de ferramentas que fixam o segundo alvo:
  `scripts/deploy/issuance-gate.test.ts`,
  `issuance-production-plan.test.ts`, `issuance-release.test.ts`,
  `sealed-receipt.test.ts`, `repository.test.ts`, `platform-smoke.test.ts`
  (o `issuanceEnv` do `/health`), `scripts/backup/offsite-backup.test.ts` e
  `scripts/repo/receipts.test.ts`.
- `.github/CODEOWNERS`: os caminhos que saem saem também dele, e os novos da
  liberação entram.
- Environments do GitHub: `nfse-production-release`, `nfse-production-gate`
  e `offsite-backup-issuance` deixam de ser usados e podem ser apagados depois
  da fase 3; `nfse-production-emergency` e `nfse-production-read` passam a
  usar a chave de deploy do site. Na fase 3, o `nfse-fiscal.yml` passou a
  usar o `capture-fiscal-emergency`, que já guarda essa chave, e os cinco
  environments do segundo alvo foram apagados em 06/12/2026.

**Documentos e skills**

- `AGENTS.md` (abertura e regra 5), `docs/plataforma/ISSUANCE.md`,
  `CERTIFICATES.md`, `ORGANIZATIONS.md`, `RETENTION.md`, `USAGE.md`,
  `arquitetura-backend.md`, `docs/operacao/emissao-nfse.md`,
  `deploy-producao.md`, `recibos.md`, `docs/desenvolvimento/ci.md`,
  `docs/v1.0/EVIDENCE-STORAGE.md` e a ADR 0007, §3, que mantinha a emissão
  fora do site.
- Skills `fiscal-review` (`regras-por-area.md`), `full-stop`, `full-send` e
  `manager`, que citam `deploy/issuance-production.json` como caminho de
  produção fiscal: passam a citar a liberação da emissão e
  `FNFE_ISSUANCE_FISCAL`.
- Termos de uso: a versão dos termos da emissão fiscal que a liberação
  aceita.

Nenhum outro fluxo depende do deployment separado: a captura, a importação,
os webhooks, o uso e a cobrança já são por ambiente e não leem `issuanceEnv`.

## Fases

1. Esta ADR e a atualização das issues #5 e #6.
2. Liberação por empresa no backend: tabela, histórico, funções do console,
   corte geral, workflows de emergência, e a troca de `issuanceEnv` e da
   lista de empresas pela liberação em todas as entradas, com testes de
   isolamento entre `sandbox` e `production` e os casos negados.
3. Console: seletor na emissão, tela de liberação com confirmação e termos,
   aviso de validade fiscal. Retirada do segundo alvo (plano, workflows,
   backup, CI e documentos). Feita em duas PRs: a retirada (#301) e o
   console.
4. Primeira nota real da Freecorps no site (#6), depois das confirmações da
   Prefeitura e do contador.

## Consequências

- O site passa a guardar notas fiscais emitidas de clientes, além das
  capturadas. Vazamento entre ambientes é falha de segurança; os testes de
  isolamento da fase 2 são requisito para ligar `FNFE_ISSUANCE_FISCAL`.
- Um erro de quem opera a empresa emite nota real. A confirmação explícita,
  os termos, o modo marcado e o aviso antes de enviar reduzem esse risco, e a
  responsabilidade pela nota é da empresa, como em qualquer emissor.
- A chave de deploy do site passa a servir também o workflow de emergência da
  emissão; valem os requisitos de proteção da `main` e dos environments da
  ADR 0007.
- A aprovação por duas pessoas da Freecorps deixa de existir para ligar; ela
  não escalava para clientes e foi a razão de a primeira nota não sair.
