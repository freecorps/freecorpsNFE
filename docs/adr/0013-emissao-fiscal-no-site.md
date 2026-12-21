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

Nenhum outro fluxo depende do deployment separado: a captura, a importação,
os webhooks, o uso e a cobrança já são por ambiente.

## Fases

1. Esta ADR e a atualização das issues #5 e #6.
2. Liberação por empresa no backend, com testes de isolamento entre `sandbox`
   e `production` e os casos negados.
3. Console (seletor na emissão, liberação com confirmação e termos, aviso de
   validade fiscal) e a retirada do segundo alvo (#301): plano, workflows,
   backup, CI, environments do GitHub e documentos.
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
