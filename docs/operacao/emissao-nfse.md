# Emissão NFS-e: produção restrita e produção fiscal

Runbook do operador da emissão NFS-e, em duas partes:

- [Fase 3, produção restrita](#fase-3-produção-restrita): abrir o transporte
  real da NFS-e para uma empresa no deployment hospedado, emitir e cancelar
  uma nota de teste e voltar ao simulador (passos 1 a 8);
- [Fase 4, produção fiscal](#fase-4-produção-fiscal): a emissão com validade
  fiscal no próprio site, liberada pela empresa no console (ADR 0013), o que
  ainda falta e a ordem até a primeira nota.

O comportamento da emissão (estados, liberação de produção, probe de mTLS e adesão,
reconciliação e códigos) está no contrato
[ISSUANCE.md](../plataforma/ISSUANCE.md); este documento só descreve a
execução.

## Fase 3, produção restrita

Issue [#197](https://github.com/freecorps/freecorpsNFE-arquivo/issues/197). O
perfil hospedado é o deployment Convex `prod:elated-possum-295`
(`APP_ENV=installation`, `PRODUCT_ENV=sandbox`, `FISCAL_ENV=disabled`,
`FNFE_CRONS=off`); o tipo `prod` do Convex não o torna produção fiscal. Abrir
o transporte real nele é exceção ao perfil "transporte fiscal desativado" e
precisa de autorização do mantenedor, registrada como a ativação de
`WEBHOOK_MODE` em [DEPLOY](deploy-producao.md). Nada aqui toca `FISCAL_ENV`: o
preflight de `scripts/deploy/deploy-platform.mjs` exige `disabled` e as variáveis da
NFS-e não fazem parte dele, então as publicações automáticas da `main`
continuam durante a janela e preservam as variáveis.

Comandos em Git Bash, a partir de `platform/`, com a chave de deploy do
deployment em `CONVEX_DEPLOY_KEY` só na sessão do operador (a mesma do secret
do environment `production`; nunca em arquivo versionado nem em log). Confira
o alvo antes de cada escrita.

### 1. Conferir o alvo e a versão

```sh
cd platform
export CONVEX_DEPLOY_KEY='prod:elated-possum-295|…'   # colar, sem gravar em arquivo
for name in APP_ENV PRODUCT_ENV FISCAL_ENV FNFE_CRONS FNFE_NFSE_SANDBOX_TRANSPORT FNFE_NFSE_RESTRICTED_COMPANIES; do
  printf '%s=%s\n' "$name" "$(bunx convex env get "$name")"
done
bunx convex env get FNFE_PLATFORM_CERT_KEYS > /dev/null && echo "FNFE_PLATFORM_CERT_KEYS presente"
curl -s https://elated-possum-295.convex.site/health
```

Esperado: `installation`, `sandbox`, `disabled`, `off`, as duas variáveis da
NFS-e ausentes e o keyring presente (o valor nunca é exibido). O `sha` do
`/health` precisa conter esta entrega.

### 2. Preparar a empresa no console

1. Owner ou admin da organização Freecorps abre
   `/app/<organização>/companies/<empresa>`, confere que a empresa é
   declarada com o CNPJ do titular do A1 e envia o PFX e a senha em
   Certificado. Espera o estado "Ativo"
   ([CERTIFICATES.md](../plataforma/CERTIFICATES.md)). O PFX não passa por
   nenhum outro canal.
2. Perfil NFS-e completo ([COMPANIES.md](../plataforma/COMPANIES.md)): Campinas
   (`3509502`), Simples (`opSimpNac` e `regApTribSN` conferidos com o
   contador), atividade 01.05 (`cTribNac` 010501, NBS) e, para o canal de
   Campinas, IM, `cTribMun`, IBS/CBS e `campinasDpsSeries`.
3. **Número inicial.** O legado já autorizou e cancelou DPS em produção
   restrita e na homologação da IMA com séries próprias. Em
   "Número inicial da DPS", ambiente sandbox, defina para cada série um início
   acima de qualquer número já usado fora da plataforma; senão o Id coincide e
   a reconciliação acharia a nota alheia.
4. O operador da emissão com papel `owner`, `admin` ou `operator` e acesso à
   empresa. O console não pede projeto; uma integração que emita pela API
   precisa de projeto com concessão `documents:issue` e `documents:cancel` da
   empresa em sandbox.
5. No dashboard do deployment, tabela `companies`, anote `_id` e
   `organizationId` da empresa.

### 3. Abrir a janela só para a empresa

```sh
bunx convex env set FNFE_NFSE_RESTRICTED_COMPANIES '<companyId>'
bunx convex env set FNFE_NFSE_SANDBOX_TRANSPORT producao-restrita
```

A lista primeiro: com a variável de transporte sozinha, nenhuma empresa sai do
simulador. A tela de emissão da empresa passa a mostrar "Homologação do
fisco (produção restrita)"; as demais continuam no simulador.

### 4. Verificar mTLS e adesão, sem emitir

```sh
bunx convex run issuanceProbe:verify '{"organizationId":"<organizationId>","companyId":"<companyId>","operator":"<login GitHub>","reason":"Fase 3 (#197): prova de mTLS e adesão antes da emissão"}'
```

Com `"productionAdhesion":true`, a resposta inclui a adesão lida no ADN de
produção. Prossiga só com `not-found`/404 na Sefin (e na IMA, para emitir em
Campinas); a leitura de cada resultado está em
[ISSUANCE.md](../plataforma/ISSUANCE.md#verificação-de-mtls-e-adesão). Registre
`aderenteEmissorNacional` das fontes, com a data. O probe também grava a
adesão em `municipalAdhesions`: por 24 horas, um `aderenteEmissorNacional` 0
recusa antes do número o não optante do Simples daquele município, em
qualquer organização do deployment, inclusive no simulador, que usa a leitura
de produção ([adesão do município](../plataforma/ISSUANCE.md#adesão-do-município)).

Para saber a alíquota e as regras que o fisco aplica ao serviço do perfil
(a rejeição L0006 compara `pAliq` com elas; no Simples sem retenção, a DPS vai
sem `pAliq`), leia os parâmetros municipais na competência da nota. Com
`cTribMun` 001, o código completo é `010501001`; repita com `010501`
(complemento `000`) se o primeiro voltar 404:

```sh
bunx convex run issuanceProbe:verify '{"organizationId":"<organizationId>","companyId":"<companyId>","operator":"<login GitHub>","reason":"Fase 3 (#197): alíquota do ISS de Campinas para L0006","municipalityCode":"3509502","parameters":{"serviceCode":"010501001","competence":"2026-10","production":true}}'
```

Leia `parameters[].json` de `aliquota` (`Aliq` vigente na competência) e de
`regimes_especiais` nas duas fontes; os dados de produção restrita são de
teste, e a alíquota que vale é a de produção. Registre os valores como
evidência antes de ajustar o perfil.

A mesma leitura fica guardada e passa a conferir o perfil e a emissão
([conferência](../plataforma/ISSUANCE.md#conferência-pelos-parâmetros-municipais)).
Para um município novo, rode o probe com o código completo de cada atividade
do perfil e `"production":true` antes da primeira nota, de novo quando o
município mudar a alíquota e a cada ano: uma leitura só confere as
competências até o fim do ano em que foi feita.

### 5. Emitir e cancelar a nota de exportação de teste

Pelo console (`/app/<organização>/issuances`), com a empresa escolhida:
mercado exportação, tomador no exterior fictício (por exemplo
`nifAbsence` 2, "não exigência do NIF", e país `US`; o 1, "dispensado do
NIF", afirmaria uma dispensa que o tomador fictício não tem) com o endereço
completo que o XSD exige (sem bairro, a região ou `N/A`). Moeda USD, valor
pequeno (`1.00`), descrição "TESTE DE INTEGRAÇÃO - SEM VALOR FISCAL", data de
hoje. Antes de enviar, o quadro "Para onde a nota vai" mostra o transporte e o
canal previsto; o servidor confirma os dois ao aceitar, e o detalhe da emissão
os registra. Confira ali que o transporte é a produção restrita antes de
acompanhar.

O canal sai da regra vigente na data da emissão (ADR 0004, §5):

| Data da emissão     | Canal da Freecorps (Simples, 01.05)          | Host                                 |
| ------------------- | -------------------------------------------- | ------------------------------------ |
| até 31/10/2026 (C5) | `campinas-adn`, homologação da IMA, RSA-SHA1 | `preprod-nfseapi.ima.sp.gov.br`      |
| desde 01/11/2026    | `sefin-nacional`, produção restrita          | `sefin.producaorestrita.nfse.gov.br` |

Na IMA, a exportação volta com E0187, de causa não identificada
([análise](../plataforma/ISSUANCE.md#canal-de-campinas)); a nota autorizada
ali foi doméstica. A prova da exportação é a da Sefin, na
[seção 8](#8-prova-da-exportação-na-sefin-a-partir-de-01112026).

Acompanhe o estado no console até `authorized` (ou `rejected` com o código do
fisco). Uma emissão em reconciliação não é reenviada à mão: a reconciliação
consulta a DPS antes. Na IMA, espere o envio cair em reconciliação
(`RESPONSE_UNREADABLE`): a resposta de sucesso ainda não é lida, e a consulta
é que autoriza. Se a operação pausar com `RECONCILIATION_REQUIRED`, use
"Retomar operação" no console. Autorizada, baixe XML e DANFSe ("NFS-e SEM
VALIDADE JURÍDICA" no cabeçalho) e cancele pelo console com o motivo `9`
("Teste de integração da plataforma, nota sem valor"). Espere `cancelled` **antes** de
fechar a janela: depois dela, o cancelamento é recusado com
`ISSUANCE_TRANSPORT_CHANGED`.

Com a janela ainda aberta, a consulta da DPS pelo Id, a mesma da
reconciliação, pode ser exercida só com leitura sobre qualquer nota da empresa
autorizada ou cancelada pela Sefin restrita, inclusive de janelas anteriores
([verificação da nota autorizada](../plataforma/ISSUANCE.md#verificação-da-nota-autorizada)):

```sh
bunx convex run issuanceProbe:verifyIssued '{"organizationId":"<organizationId>","companyId":"<companyId>","issuanceId":"<issuanceId>","operator":"<login GitHub>","reason":"Fase 3: consulta da DPS existente na Sefin restrita"}'
```

Esperado: `dps.outcome` `found` com a chave gravada, `nfse.dpsMatches`
verdadeiro e `single` verdadeiro. Não assina, não envia nem altera a emissão.

### 6. Evidência

Cada execução registra, em `docs/v1.0/evidence/197/` (README com data e
operador):

- SHA publicado (`/health`) e as variáveis conferidas no passo 1, sem o
  keyring;
- o JSON do `issuanceProbe:verify`;
- da emissão e do cancelamento: id, `target`, `transport`, `dpsId`,
  `accessKey`, `nfseNumber`, estados, códigos e rejeições, e `sha256`/tamanho
  de cada artefato;
- as ações de `certificateAudit` da empresa no período (ação, resultado,
  hora), sem outros campos.

Não versionar nem colar em ticket: PFX, senha, `FNFE_PLATFORM_CERT_KEYS`,
chave de deploy, XML ou PDF com dados do tomador, cookies e tokens. Os XMLs
ficam nos artefatos da plataforma; a evidência guarda os hashes.

### 7. Reverter para o simulado

Com toda emissão e cancelamento da empresa fora de `processing`:

```sh
bunx convex env remove FNFE_NFSE_SANDBOX_TRANSPORT
bunx convex env remove FNFE_NFSE_RESTRICTED_COMPANIES
bunx convex env get FNFE_NFSE_SANDBOX_TRANSPORT   # ausente
```

Novos pedidos voltam ao simulador. Uma operação real que ainda estiver na
fila termina `ISSUANCE_TRANSPORT_DISABLED` se nada saiu, ou fica em
reconciliação se algo pode ter chegado ao fisco; reabrir a janela retoma a
consulta. O cofre recusa o certificado a qualquer operação NFS-e fora da
política, mesmo uma action já iniciada. Se o A1 não deve continuar no
deployment hospedado, o owner o desativa no console (o envelope é removido e
os metadados ficam). Abrir a janela de novo é repetir os passos 3 a 7.

### 8. Prova da exportação na Sefin a partir de 01/11/2026

Critério da fase 3: uma NFS-e de **exportação** autorizada e cancelada na
produção restrita da Sefin Nacional. Cumprido em 02/11/2026 (sem NIF) e em
16/11/2026 (com NIF, pela REST hospedada); o roteiro serve para repetir a
prova. A regra C6 só manda o Simples de Campinas à Sefin com data de emissão
em Brasília a partir de 01/11/2026; antes disso, o mesmo pedido vai à IMA
(C5). O pedido não aceita data futura: a prova roda no próprio dia. O
comportamento esperado está nos testes "exportação de Simples de Campinas" de
`platform/convex/issuanceRestricted.test.ts` e
`packages/fiscal-nfse/export.test.ts`.

**Adesão e E0039.** A produção restrita dava `aderenteEmissorNacional` 1 para
Campinas e a produção, 0. Esta prova vai à produção restrita, então não diz se
a Sefin de produção responde E0039; a Sefin de produção autorizou exportações
do Simples de Campinas com o flag em 0
([comparação](../v1.0/evidence/6/2026-12-08/README.md)).

**Antes de marcar o dia**, registre na #197:

- o A1 "Ativo" e dentro do prazo no console do deployment hospedado;
- quem abre e fecha a janela, com a chave de deploy na sessão (passo 1) e a
  autorização do mantenedor registrada como em [DEPLOY](deploy-producao.md);
- a série da Sefin e o número inicial (pré-checagem 4);
- o mantenedor que autoriza, disponível até o cancelamento terminar. A fase 3
  não passa pelo workflow da fase 4.

**Pré-checagens, antes de abrir a janela:**

1. O SHA do `/health` do passo 1 contém a entrega a provar
   (`git merge-base --is-ancestor <commit> <sha>` sai com 0).
2. Variáveis do passo 1 como esperado, A1 "Ativo" e válido no console.
3. Perfil NFS-e da empresa, conferido com o contador: Campinas (`3509502`),
   `opSimpNac` como no cadastro do Simples na competência (E0160),
   `regApTribSN` preenchido (E0166) e `regEspTrib` 0 (E0175), atividade 01.05
   com `cTribNac` 010501 e NBS `111032200`. A IM e os campos de Campinas podem
   ficar no perfil: não vão à Sefin, salvo o `cTribMun` da atividade marcada
   para enviá-lo também à Sefin Nacional. O CST e o tipo de retenção do
   PIS/COFINS da atividade vão à Sefin quando preenchidos; confira-os com o
   contador. A exportação com o grupo IBS/CBS obrigatório é recusada
   ([Grupo IBSCBS](../plataforma/ISSUANCE.md#grupo-ibscbs)).
4. Série da Sefin: a série principal do perfil (`dpsSeries`, não a de
   Campinas), entre 1 e 49999 (E0010). Em "Número inicial da DPS", ambiente
   sandbox, um início acima de qualquer número já usado nessa série na Sefin
   restrita, inclusive pelo legado (passo 2.3). A série 2 continua a partir de 100006.
5. Tomador fictício no exterior como no passo 5, sem NIF e com
   `nifAbsence` 2.

**Ordem dos comandos:**

1. Passo 1 (alvo e versão) e passo 3 (lista primeiro, transporte depois).
2. Probe de mTLS e adesão, com a adesão de produção:

   ```sh
   bunx convex run issuanceProbe:verify '{"organizationId":"<organizationId>","companyId":"<companyId>","operator":"<login GitHub>","reason":"Fase 3 (#197): Sefin restrita antes da exportação","productionAdhesion":true}'
   ```

   Prossiga só com `not-found`/404 na Sefin restrita e
   `aderenteEmissorNacional` 1 no ADN de produção restrita. Registre o
   `adhesion` das três fontes, com a hora, no `probe-sefin-AAAA-MM-DD.json`.
   O valor do ADN de produção não bloqueia esta prova. Com
   `CONSULT_INCONCLUSIVE`, `ADN_ACCESS_DENIED` ou `TRANSPORT_FAILED`, pare e
   feche a janela (passo 7). Um 400 em vez do 404 de DPS ausente indica que a
   Sefin recusou a consulta: leia os códigos do diagnóstico antes de emitir.

3. Exportação pelo console, como no passo 5, sem alíquota nem retenção. Antes
   de enviar, "Para onde a nota vai" precisa mostrar "Homologação do fisco
   (produção restrita)" e "Sefin Nacional (ADN)"; com "Campinas (IMA, padrão
   nacional)", a data ainda é 31/10 em Brasília: não envie. Uma nota por vez.
4. No detalhe da emissão, confira o mesmo destino e transporte gravados.
5. Até `authorized`. Se cair em `reconciling`, guarde o `diagnostic` da
   tentativa, deixe a consulta resolver e use "Retomar operação" só se pausar.
6. Baixe XML e DANFSe, cancele com o motivo `9` e espere `cancelled`.
7. Opcional, na mesma janela: uma segunda exportação com NIF fictício,
   autorizada e cancelada.
8. Passo 7 (fechar a janela) e o registro abaixo.

**O que registrar em `docs/v1.0/evidence/197/`:** data, horário UTC de
abertura e fechamento da janela, operador e SHA do `/health`, as variáveis do
passo 1 (sem o keyring) e a adesão, com os JSONs saneados:

- `probe-sefin-AAAA-MM-DD.json`: o probe;
- `issuances-sefin-AAAA-MM-DD.json`: id, `target`, `transport`, rota, série
  e número, `dpsId`, `accessKey`, `nfseNumber`, estados, códigos e
  rejeições com a mensagem do fisco, tentativas com `diagnostic`, PTAX
  congelada e `sha256`/tamanho de cada artefato, do envio ao cancelamento;
- `certificate-audit-sefin-AAAA-MM-DD.json`.

Atualize o [ISSUANCE.md](../plataforma/ISSUANCE.md#o-que-não-está-provado)
e o [ACCEPTANCE.md](../v1.0/ACCEPTANCE.md) se a prova mudar o que está
provado, e comente o resultado na #197. Nada de XML, PDF ou dado do tomador,
como no passo 6.

**Rejeições previstas e o que fazer.** Toda rejeição de negócio é
definitiva: a emissão fica `rejected`, o número é consumido e nada é
reenviado. Em todos os casos, registre código e mensagem e feche a janela
(passo 7); repetir é reabrir pelos passos 3 a 7, depois de resolver a causa.

| Código | Leitura                                                                                        | Ação, antes de fechar a janela                                                                                                                                                       |
| ------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| E0039  | Campinas não está parametrizado para os emissores públicos nacionais no ambiente que respondeu | Inesperado na produção restrita. Guarde o `adhesion` do probe do mesmo dia. Não troque o canal (C6 vem da Res. CGSN 191/2026). Leve à Prefeitura (SMF/DRM) e anote na #197 e na #198 |
| E0116  | Há registro complementar da empresa no CNC de Campinas e a DPS foi sem IM                      | Pare. Enviar a IM à Sefin pede mudança em `issuanceDps.ts`, numa PR própria                                                                                                          |
| E0084  | O município emissor não confere com os cadastros CNPJ/CNC (`cLocEmi`, CNPJ e IM)               | Pare: pode ser a mesma falta de IM do E0116. Confira o cadastro e trate como o E0116 se a IM for a causa                                                                             |
| E0160  | `opSimpNac` não confere com o cadastro do Simples na competência                               | Corrija o perfil com o contador                                                                                                                                                      |
| E0010  | Série fora da faixa do aplicativo próprio                                                      | Ajuste `dpsSeries` para 1 a 49999                                                                                                                                                    |
| E1235  | Falha de schema no fisco: a DPS não segue o XSD que o ambiente valida                          | Compare a mensagem com o pacote de XSD do ambiente (a produção restrita e o `/v2` validam o 1.02) e corrija o leiaute numa PR própria, com o XSD novo fixado                         |

Qualquer outro código: registre e compare com o Anexo I do ambiente que
recusou (aba "RN DPS_NFS-e") antes de mudar perfil ou código.

## Fase 4, produção fiscal

Issue [#6](https://github.com/freecorps/freecorpsNFE/issues/6); decisão na
[ADR 0013](../adr/0013-emissao-fiscal-no-site.md), que substituiu o deployment
fiscal separado da ADR 0004 §8. A emissão real roda no site: a empresa troca o
ambiente para Produção e emite, depois de liberar a emissão no console. Nada é
publicado à parte nem cadastrado de novo. A chave geral, a liberação e o corte
estão em [ISSUANCE.md](../plataforma/ISSUANCE.md#chave-geral-do-site).

O workflow `NFS-e fiscal` (`.github/workflows/nfse-fiscal.yml`) faz uma
operação por run, escolhida em `operation`, disparada por alguém de
`authorizedActors` em `deploy/issuance-gate.json`, sem aprovação, no
environment `capture-fiscal-emergency`, o da chave do site que a captura já
usa. A organização e a empresa entram só pelo id do Convex, porque as entradas
de um run são públicas:

- `emergency_withdraw` retira e bloqueia, e `unblock` desbloqueia;
- `probe` lê a produção com o A1 da empresa, e `verify_issued` confere uma
  nota autorizada pelo id da emissão, para uma empresa liberada ou retirada
  depois de liberada; o resumo do run traz os eventos da nota na Sefin e
  avisa `Cancelamento diverge` quando o cancelamento não confere com o do
  site;
- `distribution` lê a distribuição do ADN de produção da empresa liberada
  ([Distribuição do ADN](../plataforma/ISSUANCE.md#distribuição-do-adn)).

Um resumo do deployment que não confirma o site recusa tudo, menos a
retirada, que segue com aviso. O recibo público e o recibo selado vão ao
artifact do run.

### Pré-condições para a primeira liberação

1. a prova da exportação na Sefin restrita a partir de 01/11/2026, pelo
   roteiro da [seção 8](#8-prova-da-exportação-na-sefin-a-partir-de-01112026);
2. a orientação escrita da Prefeitura de Campinas sobre o canal do Simples, ou
   `aderenteEmissorNacional` 1 no ADN de produção. Respondida na prática em
   29/11/2026: a Sefin Nacional de produção autorizou uma exportação da
   Freecorps feita no emissor web, com o flag em 0
   ([comparação](../v1.0/evidence/6/2026-12-08/README.md));
3. a confirmação escrita do contador sobre alíquota, `regApTribSN` e campos de
   exportação. A nota de 29/11/2026 diverge do site em câmbio, local da
   prestação, `cPaisResult` e tributos aproximados
   ([divergências](../v1.0/evidence/6/2026-12-08/README.md#o-que-diverge));
   cada divergência virou escolha do perfil NFS-e
   ([regra de câmbio](../plataforma/ISSUANCE.md#regra-de-câmbio),
   [campos configuráveis](../plataforma/ISSUANCE.md#campos-configuráveis-da-dps))
   e pede a resposta do contador antes da primeira nota;
4. a tela de liberação do console, com os termos e o aviso de validade
   fiscal, e a emissão guiada pelo seletor de ambiente (feita na fase 3 da
   ADR 0013);
5. o texto dos termos da emissão fiscal revisado pelo dono do projeto;
6. o leiaute da DPS de produção conferido. Sem `FNFE_ISSUANCE_SEFIN_API`, a DPS
   com `tpAmb` 1 segue o XSD v1.01-20260209, no endereço antigo da Sefin. Antes
   da primeira liberação, confira na Documentação Atual do Portal NFS-e se ele
   ainda recebe o 1.01; se não, [passe a produção ao `/v2`](#passar-a-produção-ao-v2).

### Passar a produção ao `/v2`

A Sefin de produção recebe o leiaute 1.02 só em `/v2`, desde 08/12/2026
([leiaute por ambiente](../plataforma/ISSUANCE.md#transmissão-e-reconciliação)). A troca é
uma variável do site e vale para todas as empresas liberadas:

1. Rode o `probe` de produção de uma empresa liberada. Ele consulta uma DPS
   impossível nos dois endereços; siga só se `sefin-nacional-v2` responder
   `not-found` com 404, como `sefin-nacional`. Outro desfecho (403, ou
   `uncertain` com 404) diz que o certificado ou o caminho não serve: pare e
   corrija numa PR.
2. No painel do Convex do site, grave `FNFE_ISSUANCE_SEFIN_API=v2` e confira
   `issuanceSefinApi: v2` no
   [resumo do deployment](deploy-producao.md#perfil-e-chaves-fiscais-do-site).
3. Emita uma nota, rode `verify_issued` e cancele-a se for de teste.

Para voltar, remova a variável. Uma nota já aceita termina no endereço em que
foi emitida, nos dois sentidos. Leva junto o aceite do
[CNPJ alfanumérico](../plataforma/ISSUANCE.md#cnpj-alfanumérico), que só cabe no 1.02.
Uma versão do site anterior a esta variável não conhece o endereço congelado:
com notas emitidas no `/v2`, não volte o deploy para antes dela.

### Proteções do GitHub

Conferido em 03/11/2026 com `gh api repos/freecorps/freecorpsNFE/rulesets`,
`gh api repos/freecorps/freecorpsNFE/environments` e
`gh api repos/freecorps/freecorpsNFE`:

- **Ruleset `main`**, ativo na branch padrão e sem bypass. Exige PR, os
  checks `Validate` e `Public scan` e as conversas resolvidas, e recusa
  force-push e exclusão da branch. Exige 0 aprovações e não pede revisão de
  code owner.
- **Environments.** Todos aceitam deploy só da `main`. Os do deployment de
  produção fiscal que saiu foram apagados na fase 3 da ADR 0013.
- **Segurança.** Secret scanning, push protection e private vulnerability
  reporting estão ligados.

Com 0 aprovações no ruleset, `.github/CODEOWNERS` ainda não obriga revisão:
quem tem escrita mescla a própria PR com os checks verdes. Exigir a revisão
aprovada na `main` continua a cargo dos sócios.

### Cortar a emissão

Três cortes, do menor ao maior
([ISSUANCE.md](../plataforma/ISSUANCE.md#chave-geral-do-site)):

- **A empresa retira a liberação** no console. Nada novo sai; cancelamentos e
  a reconciliação de emissões já enviadas, que só consulta e nunca reenvia,
  continuam.
- **A Freecorps retira e bloqueia** (`emergency_withdraw`). Para tudo da
  empresa, inclusive cancelamento e consulta, e impede uma nova liberação até
  o `unblock`.
- **A chave geral** (`FNFE_ISSUANCE_FISCAL` removida no painel do Convex do
  site) corta todas as empresas, do mesmo jeito.

Uma emissão já enviada que continua incerta (consulta sem a nota, com a
liberação retirada, ou nenhuma consulta, com bloqueio ou corte) esgota as
tentativas e termina `paused`, incerta, com `RECONCILIATION_REQUIRED`. Ela não
anda sozinha. Para retomá-la, primeiro desfaça o corte (a empresa libera de
novo, a Freecorps desbloqueia ou a chave geral volta). Depois retome a
operação: "Retomar operação" no console ou `POST /v1/operations/{id}/retry`,
que concede uma reconciliação além do limite
([OPERATIONS.md](../plataforma/OPERATIONS.md#recuperação-e-limites)). A
reconciliação consulta a DPS antes de qualquer reenvio. Uma operação esgotada
sem incerteza pausa com `ATTEMPTS_EXHAUSTED`. Com o fisco fora, a emissão
espera entre tentativas e só pausa depois de vários minutos (#679); a pausa
gera o alerta `operation_paused`, e `operatorSummary:stopped` lista as
emissões pausadas de todas as organizações.

**Com o GitHub ou o Actions fora do ar**, o caminho é a chave geral, no painel
do Convex do site. Registre na [#6](https://github.com/freecorps/freecorpsNFE/issues/6)
quem fez, quando e o motivo; religar é a mesma mudança ao contrário, também
registrada.

### Ordem prevista até a primeira nota

1. Com as pré-condições cumpridas, ligar `FNFE_ISSUANCE_FISCAL=enabled` no
   site e conferir `issuanceFiscal: enabled` no resumo do deployment
   ([`operatorSummary:deployment`](deploy-producao.md#perfil-e-chaves-fiscais-do-site)).
2. Na empresa Freecorps, já cadastrada no site com A1 e perfil NFS-e, o
   proprietário libera a emissão no console, aceitando os termos.
3. Rodar o probe de produção da empresa e registrar o resumo.
4. Com o [destino de webhook](#webhook-ao-app-consumidor) já cadastrado,
   trocar o ambiente para Produção e emitir a próxima fatura de exportação de
   um app consumidor da Freecorps ainda sem NFS-e, por API com uma chave de
   produção criada depois da liberação; depois, verificar a nota
   (`verify_issued`) e guardar `single`. Antes de escolher a fatura, confira
   com o contador que ela não foi emitida por outro canal: a fatura de
   28/11/2026 já saiu pelo emissor web, e emiti-la pelo site seria uma segunda
   nota para o mesmo serviço. Com `issueDate` passada, `dhEmi` vai com
   `T12:00:00-03:00`; não foi conferido se a Sefin aceita `dhEmi` retroativo.
5. Registrar a evidência como no passo 6 da fase 3: hashes, estados,
   auditoria, o histórico da liberação e a entrega do webhook, sem XML, PDF
   ou dados do tomador.

### Webhook ao app consumidor

O webhook ao app consumidor foi provado em produção em 09/12/2026 (#388): uma
NFS-e de teste pedida e cancelada pela REST levou `issuance.authorized` e
`issuance.cancelled` ao receptor abaixo, e o reenvio da entrega autorizada
voltou `DUPLICATE` sem efeito novo. Os passos abaixo repetem a prova ou montam
outro receptor.

**Receptor.** Por decisão do mantenedor (#388), recebe o Worker Cloudflare de
referência de `examples/cloudflare-webhook-receiver/`, operado pela Freecorps
na conta Cloudflare dela, num subdomínio de `nfe.freecorps.com.br`. Ele
aceita só `POST /webhook`, confere a assinatura, deduplica por `eventId` num
D1 e lê a nota pela API; guarda só ids, versões, o estado da nota e um
contador de efeitos. O destino cadastrado no console é o do projeto de API
`emissao-api`. A publicação vem antes do cadastro (passo 3 abaixo). Os
comandos rodam da raiz com `bunx wrangler … -c
examples/cloudflare-webhook-receiver/wrangler.json`.

1. Copie `wrangler.example.json` para `wrangler.json` na mesma pasta (fora do
   Git), com o domínio HTTPS do receptor em `routes` e o `database_id` de
   `d1 create freecorpsnfe-webhook-receiver`.
2. `d1 migrations apply freecorpsnfe-webhook-receiver --remote` e `deploy`.
   Sem segredos, o Worker já responde 503 a qualquer entrega.
3. `secret put FREECORPS_API_KEY`: uma chave própria do receptor, do projeto
   do passo 1 abaixo, em `production`, só com `documents:issue`. A leitura de
   `GET /v1/issuances/{id}` exige `documents:issue` ou `documents:cancel`, e
   não há escopo só de leitura. Ela não é a chave de quem emite; revogue-a se
   o Worker sair do ar. Vencida, o receptor responde 503 aos eventos de
   emissão (o `webhook.test` continua 2xx, porque não lê a API) até receber
   uma chave nova pelo mesmo `secret put`.
4. Depois do cadastro do passo 3 abaixo, `secret put
   FREECORPS_WEBHOOK_SECRETS` com `[{"version":1,"secret":"whsec_…"}]`, antes
   do teste sintético. Os segredos entram lidos do terminal, nunca de arquivo
   no repositório nem de argumento de comando.

Os logs de invocação ficam desligados no `wrangler.example.json`, porque
guardariam os cabeçalhos com a assinatura; o Worker só registra status e
código. O receptor responde 204 com o código no cabeçalho `X-Receiver-Code`,
400 para assinatura ou ambiente errados e 503 quando a API falha ou ainda não
tem a versão do evento, para a plataforma tentar de novo.

1. **Projeto.** A nota sai por API: o que o console pede pertence ao projeto
   do console, que não tem webhooks
   ([ISSUANCE.md](../plataforma/ISSUANCE.md#console)). A concessão do projeto
   para a Freecorps em `production` precisa de `documents:issue`,
   `documents:cancel` e `webhooks:manage`
   ([escopos](../plataforma/WEBHOOKS.md#destinos-permissões-e-segredos)).
2. **Eventos.** `issuance.authorized` é o do aceite; assine também
   `issuance.rejected`, `issuance.cancelled` e
   `issuance.cancellation_rejected`
   ([catálogo](../plataforma/WEBHOOKS.md#eventos-e-identidade)). O corpo só
   traz ids; o receptor lê a nota por `GET /v1/issuances/{id}?companyId=`.
3. **Cadastro.** No console do site, no ambiente Produção, em
   `/app/<organização>/developer/webhooks/<projeto>`, ou por
   `POST /v1/webhook-endpoints` na API do site, com chave do
   projeto e `X-Environment: production`
   ([REST](../plataforma/WEBHOOKS.md#rest-e-painel)). URL HTTPS, nome DNS,
   porta 443. O segredo `whsec_…` aparece uma vez: vai direto ao receptor,
   nunca a ticket ou evidência. O preflight da publicação do site já exige
   `WEBHOOK_MODE=https` ([deploy-producao.md](deploy-producao.md#configuração)).
4. **Teste sintético.** "Enviar teste sintético" no painel, ou
   `POST /v1/webhook-endpoints/{id}/test` com `Idempotency-Key`: o
   `webhook.test` precisa terminar em 2xx no histórico. Prova o transporte e a
   assinatura, não o evento da nota.
5. **Assinatura.** O receptor confere `X-Fnfe-Signature` com `verifyWebhook`
   (`@freecorps/freecorpsnfe-sdk/webhooks`) sobre os bytes originais do corpo, recusa
   qualquer outro resultado e deduplica por `eventId` na mesma transação do
   efeito, como o Worker de referência
   ([assinatura](../plataforma/WEBHOOKS.md#assinatura-e-verificação)).
6. **Entrega.** Depois do `authorized`, o histórico do destino
   (`GET /v1/webhook-deliveries?endpointId=…` ou o painel) mostra
   `issuance.authorized` confirmado, com `eventId`, `deliveryId` e HTTP; o
   receptor registra o mesmo `eventId` e `resource.version`.
7. **Reenvio sem efeito novo.** Reenvie essa entrega já confirmada ("Reenviar
   entrega" no painel, ou `POST /v1/webhook-deliveries/{id}/retry` com
   `{ expectedGeneration }` e `Idempotency-Key`). A tentativa nova leva o
   mesmo `eventId` e `deliveryId`; o receptor responde 2xx e não repete o
   efeito.

**Evidência**, junto da do passo 6: id do destino e eventos assinados, sem a
URL se ela for privada; da entrega de `issuance.authorized`, `eventId`,
`deliveryId`, geração e HTTP de cada tentativa, antes e depois do reenvio; e,
do receptor, eventos únicos e efeitos antes e depois. No Worker de referência,
a consulta é
`d1 execute freecorpsnfe-webhook-receiver --remote --command "SELECT e.id, e.resource_version, e.secret_version, (SELECT group_concat(code)
FROM deliveries d WHERE d.event_id = e.id) AS attempts FROM events e; SELECT
state, version, effects FROM issuances"`, que devolve só ids, versões e
códigos. Nunca o segredo, o cabeçalho de assinatura nem o corpo devolvido pelo
receptor.
