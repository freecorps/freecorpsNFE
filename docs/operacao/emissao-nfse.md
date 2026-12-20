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
execução e muda a cada janela autorizada.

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
   Certificado. Espera o estado "Ativo": a validação confere senha, chave,
   prazo, uso de autenticação e o CNPJ no OID ICP-Brasil
   ([CERTIFICATES.md](../plataforma/CERTIFICATES.md)). O PFX não passa por nenhum outro
   canal.
2. Perfil NFS-e completo ([COMPANIES.md](../plataforma/COMPANIES.md)): Campinas
   (`3509502`), Simples (`opSimpNac` e `regApTribSN` conferidos com o
   contador), atividade 01.05 (`cTribNac` 010501, NBS) e, para o canal de
   Campinas, `cTribMun`, IBS/CBS e `campinasDpsSeries`.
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

Em 09/10/2026, o probe deu `not-found` na Sefin restrita e na IMA e
`aderenteEmissorNacional` 1 no ADN restrito e **0** no ADN de produção. Os
probes rodaram antes do critério do 404 com JSON: provam o handshake mTLS, não
o formato do 404 (evidência). Em 16/11/2026, já com o critério, o probe deu
`not-found` de novo nas duas: a Sefin restrita e a IMA trazem o JSON de
ausência no 404 de DPS ausente
([evidência](../v1.0/evidence/244/2026-11-16/README.md)).

```sh
bunx convex run issuanceProbe:verify '{"organizationId":"<organizationId>","companyId":"<companyId>","operator":"<login GitHub>","reason":"Fase 3 (#197): prova de mTLS e adesão antes da emissão"}'
```

Com `"productionAdhesion":true`, a resposta inclui a adesão lida no ADN de
produção. Prossiga só com `not-found`/404 na Sefin (e na IMA, para emitir em
Campinas). Registre
`aderenteEmissorNacional` das fontes, com a data: o de produção alimenta a
pré-condição de adesão da fase 4. O probe também grava a resposta do ADN restrito
e do ADN de produção em `municipalAdhesions`: por 24 horas, um
`aderenteEmissorNacional` 0 recusa antes do número o não optante do Simples
daquele município, em qualquer organização do deployment, inclusive no
simulador, que usa a leitura de produção
([adesão do município](../plataforma/ISSUANCE.md#adesão-do-município)).

Para saber a alíquota e as regras que o fisco aplica ao serviço do perfil
(a rejeição L0006 compara `pAliq` com elas; no Simples sem retenção, a DPS vai
sem `pAliq`), leia os parâmetros municipais de
Campinas na competência da nota. Com `cTribMun` 001, o código completo é
`010501001`; repita com `010501` (complemento `000`) se o primeiro voltar 404:

```sh
bunx convex run issuanceProbe:verify '{"organizationId":"<organizationId>","companyId":"<companyId>","operator":"<login GitHub>","reason":"Fase 3 (#197): alíquota do ISS de Campinas para L0006","municipalityCode":"3509502","parameters":{"serviceCode":"010501001","competence":"2026-10","production":true}}'
```

Leia `parameters[].json` de `aliquota` (`Aliq` vigente na competência) e de
`regimes_especiais` nas duas fontes; os dados de produção restrita são de
teste, e a alíquota que vale é a de produção. Registre os valores como
evidência antes de ajustar o perfil.

A mesma leitura fica guardada (`nfseMunicipalParameters`, #815): a partir
dela, o perfil recusa um `cTribMun` que o município não parametrizou e a
emissão recusa, antes de reservar número, a alíquota diferente da vigente
([conferência](../plataforma/ISSUANCE.md#conferência-pelos-parâmetros-municipais)).
Para um município novo fora de Campinas, rode o probe com o código completo
de cada atividade do perfil e `"production":true` antes da primeira nota, de
novo quando o município mudar a alíquota e a cada ano: uma leitura só confere
as competências até o fim do ano em que foi feita.

### 5. Emitir e cancelar a nota de exportação de teste

Pelo console (`/app/<organização>/issuances`), com a empresa escolhida:
mercado exportação, tomador no exterior fictício (por exemplo
`nifAbsence` 2, "não exigência do NIF", e país `US`; o 1, "dispensado do
NIF", afirmaria uma dispensa que o tomador fictício não tem) com o endereço
completo que o XSD exige: código postal, cidade, estado ou região,
logradouro, número e bairro (sem bairro, a região ou `N/A`). Moeda USD, valor pequeno (`1.00`), descrição
"TESTE DE INTEGRAÇÃO - SEM VALOR FISCAL", data de hoje. Antes de enviar, o
quadro "Para onde a nota vai" do formulário mostra o transporte e o canal
previsto ("Campinas (IMA, padrão nacional)" ou "Sefin Nacional (ADN)"); o
servidor confirma os dois ao aceitar, e o detalhe da emissão os registra.
Confira ali que o transporte é a produção restrita antes de acompanhar.

A primeira tentativa, em 09/10/2026, foi rejeitada pela IMA com L9999
("Arquivo em desacordo com o XML Schema"): `verAplic` com 25 caracteres
(máximo 20) e `end` do tomador sem `xBairro`. As duas causas foram corrigidas
e a DPS agora é validada no XSD oficial antes do envio; uma nova recusa
local aparece como `DPS_SCHEMA_INVALID`, sem nada transmitido. As tentativas
seguintes de exportação voltaram da IMA com E0187, com NIF e com `cNaoNIF`,
de causa não identificada
([análise](../plataforma/ISSUANCE.md#canal-de-campinas)). A nota autorizada
e cancelada em 09/10 foi doméstica: Simples sem retenção, sem alíquota,
tomador com CNPJ sintético e os mesmos dados de teste. Até 31/10, a
exportação da Freecorps só sai pela IMA; a prova da exportação é a da
Sefin, na [seção 8](#8-prova-da-exportação-na-sefin-a-partir-de-01112026).

O canal sai da regra vigente na data da emissão (ADR 0004, §5):

| Data da emissão     | Canal da Freecorps (Simples, 01.05)          | Host                                 |
| ------------------- | -------------------------------------------- | ------------------------------------ |
| até 31/10/2026 (C5) | `campinas-adn`, homologação da IMA, RSA-SHA1 | `preprod-nfseapi.ima.sp.gov.br`      |
| desde 01/11/2026    | `sefin-nacional`, produção restrita          | `sefin.producaorestrita.nfse.gov.br` |

O critério da fase 3 é a Sefin: a partir de 01/11/2026, pelo roteiro da
[seção 8](#8-prova-da-exportação-na-sefin-a-partir-de-01112026). Em
09/10/2026, o ADN de produção restrita dava `aderenteEmissorNacional` 1 para
Campinas e o de produção, 0. Se esse 0 ainda leva a Sefin a responder E0039
depois de 01/11 está em aberto ([adesão e E0039](#8-prova-da-exportação-na-sefin-a-partir-de-01112026));
um E0039 deixa a emissão `rejected`, com o número consumido e sem efeito
fiscal.
Antes de 01/11, a emissão prova o canal da IMA: em 09/10/2026, envio,
consulta por DPS, download da NFS-e, cancelamento e RSA-SHA1 no endpoint
novo.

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

A execução de 09/10/2026 está em
evidence/197/README.md. Uma nova execução acrescenta
o próprio registro ao lado, em `docs/v1.0/evidence/197/` (README com data e
operador):

- SHA publicado (`/health`) e as variáveis conferidas no passo 1, sem o
  keyring;
- o JSON do `issuanceProbe:verify`;
- da emissão e do cancelamento: id, `target`, `transport`, `dpsId`,
  `accessKey`, `nfseNumber`, estados, códigos e rejeições, e `sha256`/tamanho
  de cada artefato (`IssuanceView.artifacts`);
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

Critério que falta na fase 3: uma NFS-e de **exportação** autorizada e
cancelada na produção restrita da Sefin Nacional. A regra C6 só manda o
Simples de Campinas à Sefin com data de emissão em Brasília a partir de
01/11/2026 (00:00 em Brasília, 03:00Z); antes disso, o mesmo pedido vai à
IMA (C5). O pedido não aceita data futura: a prova roda no próprio dia.
O comportamento esperado está nos testes "exportação de Simples de
Campinas" de `platform/convex/issuanceRestricted.test.ts` e
`packages/fiscal-nfse/export.test.ts`, e o contrato em
[ISSUANCE.md](../plataforma/ISSUANCE.md#canal-de-campinas).

**Calendário.** 01/11/2026 é domingo e 02/11 é feriado nacional (Finados); o
primeiro dia útil com a regra C6 é a terça, 03/11. Em qualquer desses três
dias, a PTAX da exportação é o boletim de 30/10 (sexta):
`ptaxForReference` (`packages/fiscal-nfse/src/ptax.ts`) começa no dia
anterior à `issueDate` e recua dia a dia até achar boletim, por no máximo
`LOOKBACK_DAYS` (10) dias. Rodar no fim de semana ou no feriado não muda o
canal nem a PTAX; muda quem está disponível.

**Adesão e E0039.** Fato: em 09/10/2026, `aderenteEmissorNacional` de
Campinas era 1 no ADN de produção restrita e 0 no de produção
(probe). Hipótese: pela
[notícia do Portal NFS-e de 28/09/2026](https://www.gov.br/nfse/pt-br/noticias/nova-funcionalidade-no-painel-administrativo-municipal-permite-antecipar-a-adocao-do-emissor-nacional-para-optantes-pelo-simples-nacional),
a partir de 01/11/2026 "todos os contribuintes enquadrados no Simples Nacional
estarão habilitados a utilizar os Emissores Nacionais, independentemente da
opção adotada pelo município"; se valer, a Sefin não recusaria o Simples de
Campinas com E0039 mesmo com o flag em 0. A hipótese não foi observada. O
valor do flag depois de 01/11 é dado a colher nesta janela (passo 2 da ordem
abaixo).
Esta prova vai à produção restrita, onde o flag já era 1, então não diz se a
Sefin de produção ainda responde E0039; isso só a fase 4 observa. A
pré-condição da fase 4 não muda: `aderenteEmissorNacional` 1 no ADN de
produção ou orientação escrita da Prefeitura
([pré-condições](#pré-condições-para-a-primeira-liberação)). Em 29/11/2026,
a Sefin de produção autorizou uma exportação da Freecorps pelo emissor web,
com o flag em 0 nas leituras de 16/11 e 07/12: o Simples de Campinas não foi
recusado com E0039
([comparação](../v1.0/evidence/6/2026-12-08/README.md)).

**Antes de marcar o dia.** Cada item precisa de um nome ou de um valor
registrado na #197 antes da janela. Hoje (23/10/2026) estão todos pendentes:

- **A1 ativo no deployment hospedado.** Em 09/10, o certificado
  `ns7a4zg2cyjwx6fvb2gnbn4a6h8fzetj`, versão 1, foi enviado e validado
  (evidência). Conferir no
  console que ele continua "Ativo" e dentro do prazo; a data de vencimento não
  está registrada no repositório. Pendente.
- **Quem abre e fecha a janela.** A pessoa com a chave de deploy de
  `prod:elated-possum-295` na sessão (passo 1), com a autorização do
  mantenedor registrada como em [DEPLOY](deploy-producao.md). Em 09/10 foi
  um dos sócios. Para 01/11 em diante: pendente.
- **Série e número da Sefin.** O valor de `dpsSeries` no perfil
  (pré-checagem 4) e um número inicial acima de tudo que o legado já usou
  nessa série na Sefin restrita. A evidência de 09/10 registra só a série de
  Campinas (20001) e o início 100000; a série da Sefin e o maior número do
  legado nela não estão registrados. Pendente.
- **Quem autoriza.** O mantenedor que autoriza a janela precisa estar
  disponível no dia, até o cancelamento terminar. A fase 3 não passa pelo
  workflow aprovado da fase 4. Pendente, sobretudo para 01/11 e 02/11.

**Pré-checagens, antes de abrir a janela:**

1. A data em Brasília é 01/11/2026 ou posterior, e o SHA do `/health` do
   passo 1 contém o merge da #336 (ou `8747002`, já que o código de produção
   não muda nessa PR): `git merge-base --is-ancestor 8747002 <sha>` sai
   com 0.
2. Variáveis do passo 1 como esperado, A1 "Ativo" e válido no console.
3. Perfil NFS-e da empresa, conferido com o contador: Campinas (`3509502`),
   `opSimpNac` 3 como no cadastro do Simples na competência (E0160),
   `regApTribSN` preenchido (E0166) e `regEspTrib` 0 (E0175), atividade 01.05
   com `cTribNac` 010501 e NBS `111032200`. A IM e os campos de Campinas
   (`cTribMun`, IBS/CBS, `campinasDpsSeries`) podem ficar no perfil: não vão
   à Sefin, salvo o `cTribMun` da atividade marcada para enviá-lo também à
   Sefin Nacional, se o contador o informa. O CST e o tipo de retenção do
   PIS/COFINS da atividade vão à Sefin quando preenchidos; confira-os com o
   contador. O IBS/CBS do Simples no 01.05 só passa a ir em fatos geradores
   desde 01/03/2027 (Ato Conjunto RFB/CGIBS 7/2026), e a exportação com ele é
   recusada
   ([Grupo IBSCBS](../plataforma/ISSUANCE.md#grupo-ibscbs)).
4. Série da Sefin: a série principal do perfil (`dpsSeries`, não a de
   Campinas), entre 1 e 49999 (E0010). Em "Número inicial da DPS", ambiente
   sandbox, um início acima de qualquer número já usado nessa série na Sefin
   restrita, inclusive pelo legado (passo 2.3).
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
   `adhesion` das três fontes, com a hora, no `probe-sefin-AAAA-MM-DD.json` e
   na tabela de adesão
   do registro: é a primeira leitura depois de 01/11. O valor do ADN de
   produção, 0 ou 1, não bloqueia esta prova; ele vai à #198 como dado da
   pré-condição de adesão. Com
   `CONSULT_INCONCLUSIVE`, `ADN_ACCESS_DENIED` ou `TRANSPORT_FAILED`, pare e
   feche a janela (passo 7).

3. Exportação pelo console, como no passo 5: competência 2026-11, mercado
   exportação, USD `1.00`, descrição "TESTE DE INTEGRAÇÃO - SEM VALOR
   FISCAL", sem alíquota nem retenção. Antes de enviar, "Para onde a nota
   vai" precisa mostrar "Homologação do fisco (produção restrita)" e "Sefin
   Nacional (ADN)"; com "Campinas (IMA, padrão nacional)", a data ainda é
   31/10 em Brasília: não envie. Uma nota por vez.
4. No detalhe da emissão, confira o mesmo destino e transporte gravados.
5. Até `authorized`: pelo manual da API, a Sefin responde ao envio com a
   chave e o XML da NFS-e. Se cair em `reconciling`, guarde o `diagnostic`
   da tentativa, deixe a consulta resolver e use "Retomar operação" só se
   pausar.
6. Baixe XML e DANFSe, cancele com o motivo `9` e espere `cancelled`.
7. Opcional, na mesma janela: uma segunda exportação com NIF fictício,
   autorizada e cancelada.
8. Passo 7 (fechar a janela) e o registro abaixo.

**O que registrar em `docs/v1.0/evidence/197/`:** preencha o esqueleto
README-sefin.md com data, horário UTC
de abertura e fechamento da janela, operador e SHA do `/health`, as variáveis
do passo 1 (sem o keyring) e a adesão, e acrescente os JSONs saneados como os
de 09/10:

- `probe-sefin-AAAA-MM-DD.json`: o probe;
- `issuances-sefin-AAAA-MM-DD.json`: id, `target`, `transport`, rota, série
  e número, `dpsId`, `accessKey`, `nfseNumber`, estados, códigos e
  rejeições com a mensagem do fisco, tentativas com `diagnostic`, PTAX
  congelada (`quoteDate` esperado 2026-10-30 para emissões de 01 a 03/11,
  porque 31/10 e 01/11 são fim de semana e 02/11 é feriado) e
  `sha256`/tamanho de cada artefato, do envio ao cancelamento;
- `certificate-audit-sefin-AAAA-MM-DD.json`.

Atualize o README da pasta (critérios, "O que não está provado" e
pendências), o [ISSUANCE.md](../plataforma/ISSUANCE.md#o-que-não-está-provado)
e o [ACCEPTANCE.md](../v1.0/ACCEPTANCE.md), e comente o resultado na #197.
Nada de XML, PDF ou dado do tomador, como no passo 6.

**Rejeições previstas e o que fazer.** Toda rejeição de negócio é
definitiva: a emissão fica `rejected`, o número é consumido e nada é
reenviado. Em todos os casos, registre código e mensagem e feche a janela
(passo 7); repetir é reabrir pelos passos 3 a 7, depois de resolver a causa.

| Código | Leitura                                                                                        | Ação, antes de fechar a janela                                                                                                                                                                                                         |
| ------ | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E0039  | Campinas não está parametrizado para os emissores públicos nacionais no ambiente que respondeu | Inesperado: o flag de produção restrita era 1 em 09/10. Guarde o `adhesion` do probe do mesmo dia. Não troque o canal (C6 vem da Res. CGSN 191/2026). Leve à Prefeitura (SMF/DRM) e anote na #197 e na #198                            |
| E0116  | Há registro complementar da empresa no CNC de Campinas e a DPS foi sem IM                      | Pare. Enviar a IM à Sefin pede mudança em `issuanceDps.ts`, numa PR própria                                                                                                                                                            |
| E0084  | O município emissor não confere com os cadastros CNPJ/CNC (`cLocEmi`, CNPJ e IM)               | Pare: pode ser a mesma falta de IM do E0116. Confira o cadastro e trate como o E0116 se a IM for a causa                                                                                                                               |
| E0160  | `opSimpNac` não confere com o cadastro do Simples na competência                               | Corrija o perfil com o contador                                                                                                                                                                                                        |
| E0010  | Série fora da faixa do aplicativo próprio                                                      | Ajuste `dpsSeries` para 1 a 49999                                                                                                                                                                                                      |
| E1235  | Falha de schema no fisco: a DPS não segue o XSD que o ambiente valida                          | Compare a mensagem com o pacote de XSD do ambiente (a produção restrita valida o da NT 009 desde 20/10/2026, a causa da recusa de 02/11/2026, hoje no pacote de 24/11/2026) e corrija o leiaute numa PR própria, com o XSD novo fixado |

Qualquer outro código: registre e compare com o Anexo I v1.01-20260209
(aba "RN DPS_NFS-e"), ou com o da produção restrita de 24/11/2026 quando a
recusa vier dela, antes de mudar perfil ou código.

Em 02/11/2026, a primeira janela terminou em E1235: a DPS seguia o leiaute
de produção, e a produção restrita já valida o da NT 009. Com a #720
publicada, a segunda janela autorizou e cancelou a exportação (série 2 nº
100001); o critério da fase 3 está cumprido
(registro). Em 16/11/2026, uma janela da
[#244](https://github.com/freecorps/freecorpsNFE/issues/244) autorizou e cancelou a
exportação com tomador com NIF (série 2 nº 100002), pedida pela REST
hospedada com uma chave de API sandbox criada para a janela
([registro](../v1.0/evidence/244/2026-11-16/README.md)). Uma nova janela
continua a série 2 a partir de 100003.

Em 07/12/2026, a janela da #6 para o leiaute de 24/11/2026 abriu às
11:51:49Z e fechou às 11:52:13Z sem emitir: o probe recebeu da Sefin
restrita **400**, com o envelope do fisco (`tipoAmbiente`,
`dataHoraProcessamento`, `erro`), em vez do 404 de DPS ausente. A série 99999
da DPS impossível estava fora da faixa de 1 a 49999 do aplicativo próprio; o
probe passou a usar a série 49999, e o diagnóstico passou a guardar os códigos
de erro do fisco (`codes`). Adesão no mesmo probe: ADN de produção restrita
1/1 e ADN de produção 1/0, como em 16/11. A série 2 continua em 100002.
Com a #303 publicada, uma segunda janela, das 12:05:15Z às 12:05:35Z,
também sem emitir, recebeu de novo 400, agora com o código E2400 ("O ID da
DPS deve conter 42 números"): a Sefin restrita passou a recusar o Id com o
prefixo "DPS" na consulta. A série não era a causa. A consulta da Sefin
passou a usar os 42 dígitos; sem isso, uma emissão em reconciliação também
não acharia a própria DPS. Com a #304 publicada, a exportação da série 2 nº 100003
foi autorizada (NFS-e nº 3) e cancelada no leiaute de 24/11/2026
([registro](../v1.0/evidence/6/2026-12-07/README.md)). Em 08/12/2026, uma
janela da #244, das 14:07:51Z às 14:08:07Z, sem emitir, rodou
`verifyIssued` sobre as notas nº 100001 a 100003: a Sefin restrita achou as
três DPS pelo Id com a chave gravada
([registro](../v1.0/evidence/244/2026-12-08/README.md)). Uma nova janela
continua a série 2 a partir de 100004.

## Fase 4, produção fiscal

Issue [#6](https://github.com/freecorps/freecorpsNFE/issues/6); decisão na
[ADR 0013](../adr/0013-emissao-fiscal-no-site.md), que substituiu o deployment
fiscal separado da ADR 0004 §8. A emissão real roda no site: a empresa troca o
ambiente para Produção e emite, depois de liberar a emissão no console. Nada é
publicado à parte nem cadastrado de novo. O contrato está em
[ISSUANCE.md](../plataforma/ISSUANCE.md#chave-geral-do-site).

### O que já existe na `main`

- **Chave geral.** `FNFE_ISSUANCE_FISCAL=enabled` no deployment do site deixa
  as empresas liberarem. Ausente, ou com outro valor, é o corte geral. O
  resumo do deployment
  ([`operatorSummary:deployment`](deploy-producao.md#perfil-e-chaves-fiscais-do-site))
  informa `issuanceFiscal`. `FNFE_ISSUANCE_ENV` e
  `FNFE_NFSE_PRODUCTION_COMPANIES`, do deployment separado, derrubam o perfil
  se existirem, mesmo vazias.
- **Liberação pela empresa.** `issuanceFiscal.enable` e `disable`, para
  proprietário ou administrador, com os
  [termos da emissão fiscal](../termos/README.md#termos-da-emissão-fiscal), o
  A1 próprio, o perfil NFS-e e sem bloqueio
  ([ISSUANCE.md](../plataforma/ISSUANCE.md#liberação-da-emissão-real)). A tela
  fica em Emissão NFS-e, com Produção escolhida na lateral: o que falta, os
  termos, o aceite e "Ativar emissão real"; depois, "Desativar". Com
  `FNFE_ISSUANCE_FISCAL` desligada, a tela diz que a emissão real está
  indisponível e nenhuma empresa ativa.
- **Workflow `NFS-e fiscal`** (`.github/workflows/nfse-fiscal.yml`). Uma
  operação por run, escolhida em `operation`, disparada por alguém de
  `authorizedActors` em `deploy/issuance-gate.json`, sem aprovação, no
  environment `capture-fiscal-emergency`, o da chave do site
  (`FNFE_SITE_DEPLOY_KEY`) que a captura já usa. A organização e a empresa
  entram só pelo id do Convex, porque as entradas de um run são públicas:
  - `emergency_withdraw` retira e bloqueia, e `unblock` desbloqueia
    (`internal.issuanceFiscal.set`);
  - `probe` lê a produção com o A1 da empresa (`internal.issuanceProbe.verify`
    com `environment: "producao"`), e `verify_issued` confere uma nota
    autorizada pelo id da emissão (`verifyIssued`), para uma empresa liberada
    ou retirada depois de liberada. O resumo do run traz também os eventos
    da nota na Sefin (tipo, sequência e data de processamento) e se o
    cancelamento confere com o do site; uma divergência vira aviso
    `Cancelamento diverge` no run;
  - `distribution` lê a distribuição do ADN de produção da empresa liberada
    (`internal.issuanceProbe.distribution`, #16), com orçamento fixo de
    leituras; o recibo público traz NSU, tipos, hashes e os 6 últimos dígitos
    da chave, nunca o XML
    ([Distribuição do ADN](../plataforma/ISSUANCE.md#distribuição-do-adn)).

  As verificações estão em `scripts/lib/nfse-fiscal.mjs`, e as do run em
  `scripts/lib/issuance-gate.mjs`. Um resumo do deployment
  (`operatorSummary:deployment`) que não confirma o site recusa tudo, menos a
  retirada, que segue com aviso. O recibo público e o recibo selado vão ao
  artifact do run.

### Pré-condições para a primeira liberação

1. a prova da exportação na Sefin restrita a partir de 01/11/2026, pelo
   roteiro da [seção 8](#8-prova-da-exportação-na-sefin-a-partir-de-01112026);
2. a orientação escrita da Prefeitura de Campinas sobre o canal do Simples, ou
   `aderenteEmissorNacional` 1 no ADN de produção. Respondida na prática em
   29/11/2026: a Sefin Nacional de produção autorizou uma exportação da
   Freecorps feita no emissor web, com o flag em 0 nas leituras de 16/11 e
   07/12 ([comparação](../v1.0/evidence/6/2026-12-08/README.md)). A nota saiu
   pelo emissor web; o envio por API à produção ainda não foi provado;
3. a confirmação escrita do contador sobre alíquota, `regApTribSN` e campos de
   exportação. A nota de 29/11/2026 confirma `regApTribSN` 1, a alíquota
   ausente e o `comExt` do site, e diverge no câmbio (PTAX de compra, não de
   venda), no local da prestação, em `cPaisResult` e nos tributos aproximados
   ([divergências](../v1.0/evidence/6/2026-12-08/README.md#o-que-diverge)).
   Desde a #369, a cotação de compra e o truncamento são escolha do perfil
   NFS-e ([regra de câmbio](../plataforma/ISSUANCE.md#regra-de-câmbio)), e
   desde a #381 também a data da fatura como referência da PTAX. Desde a
   #474, o local da prestação no país do tomador e a omissão do
   `cPaisResult` são opções da atividade, desligadas por padrão, e desde a
   #476 os tributos aproximados saem dos percentuais da atividade, com o
   `tribFed/piscofins` (CST e tipo de retenção) da atividade desde a #477
   ([campos configuráveis](../plataforma/ISSUANCE.md#campos-configuráveis-da-dps)).
   Cada divergência pede a resposta do contador antes da primeira nota;
4. a tela de liberação do console, com os termos e o aviso de validade
   fiscal, e a emissão guiada pelo seletor de ambiente (feita na fase 3 da
   ADR 0013);
5. o texto dos termos da emissão fiscal revisado pelo dono do projeto;
6. o leiaute da DPS de produção conferido. A DPS com `tpAmb` 1 segue o XSD
   v1.01-20260209, o único publicado na Documentação Atual do Portal NFS-e.
   A produção restrita passou ao leiaute da NT 009 em 20/10/2026 e recusou o
   anterior com E1235 em 02/11/2026. Na página "Atualizações e implantações",
   conferida em 06/12/2026, as mudanças de 20/10 e de 25/11 (pacote da
   restrita de 24/11) estão só na coluna da produção restrita, e a
   Documentação Atual ainda lista só o v1.01-20260209. Antes da primeira
   liberação, confira na Documentação Atual qual pacote de XSD vale para a
   produção; se for o da NT 009, a DPS de `tpAmb` 1 passa a esse leiaute
   (`layout` em `platform/convex/lib/issuanceDps.ts`, com o XSD fixado em
   `packages/fiscal-nfse`) numa PR própria, antes da primeira nota real.

### Proteções do GitHub

Conferido em 03/11/2026, com o código no repositório público
`freecorps/freecorpsNFE`, com `gh api repos/freecorps/freecorpsNFE/rulesets`,
`gh api repos/freecorps/freecorpsNFE/environments` e
`gh api repos/freecorps/freecorpsNFE`:

- **Ruleset `main`**, ativo na branch padrão e sem bypass. Exige PR, os
  checks `Validate` e `Public scan` e as conversas resolvidas, e recusa
  force-push e exclusão da branch. Exige 0 aprovações e não pede revisão de
  code owner.
- **Environments.** Todos aceitam deploy só da `main`. Os do deployment de
  produção fiscal que saiu (`nfse-production-gate`, `nfse-production-release`,
  `nfse-production-emergency`, `nfse-production-read` e
  `offsite-backup-issuance`) foram apagados em 06/12/2026, na fase 3 da
  ADR 0013.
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
sem incerteza pausa com `ATTEMPTS_EXHAUSTED`. Com o fisco fora (503, 429 ou
timeout), a emissão espera de 1 a 5 minutos entre tentativas e só pausa depois
de cerca de 17 minutos (#679,
[OPERATIONS.md](../plataforma/OPERATIONS.md#recuperação-e-limites)); a pausa
gera o alerta `operation_paused`, e `operatorSummary:stopped` lista as
emissões pausadas de todas as organizações.

**Com o GitHub ou o Actions fora do ar**, o caminho é a chave geral, no painel
do Convex do site. Registre na [#6](https://github.com/freecorps/freecorpsNFE/issues/6)
quem fez, quando e o motivo; religar é a mesma mudança ao contrário, também
registrada.

### Ordem prevista até a primeira nota

1. Com as pré-condições cumpridas, ligar `FNFE_ISSUANCE_FISCAL=enabled` no
   site e conferir `issuanceFiscal: enabled` no resumo do deployment
   (`operatorSummary:deployment`).
2. Na empresa Freecorps, já cadastrada no site com A1 e perfil NFS-e, o
   proprietário libera a emissão no console, aceitando os termos.
3. Rodar o probe de produção da empresa (`environment: "producao"`) e
   registrar o resumo.
4. Com o [destino de webhook](#webhook-ao-app-consumidor) já cadastrado,
   trocar o ambiente para Produção e emitir a próxima fatura de exportação de
   um app consumidor da Freecorps ainda sem NFS-e, por API com uma chave de
   produção criada depois da liberação; depois, verificar a nota
   (`verifyIssued`) e guardar `single`.

   A fatura de 28/11/2026, antes prevista aqui, já tem NFS-e: saiu pelo
   emissor web em 29/11/2026
   ([comparação](../v1.0/evidence/6/2026-12-08/README.md)). Não a emita pelo
   site: seria uma segunda nota para o mesmo serviço. Antes de escolher a
   fatura, confira com o contador que ela não foi emitida por outro canal.

   A API aceita `issueDate` passada e recusa a futura
   (`ISSUANCE_DATE_FUTURE`). Com `issueDate` passada, `dhEmi` vai com
   `T12:00:00-03:00`. Não foi conferido se a Sefin aceita `dhEmi` retroativo.

5. Registrar a evidência como no passo 6 da fase 3: hashes, estados,
   auditoria, o histórico da liberação e a entrega do webhook, sem XML, PDF
   ou dados do tomador.

### Webhook ao app consumidor

O webhook entregue ao app consumidor era o último critério da #6 e passou
para a #388. Ele foi provado em produção em 09/12/2026: uma NFS-e de teste
pedida e cancelada pela REST levou `issuance.authorized` e
`issuance.cancelled` ao receptor abaixo, e o reenvio da entrega autorizada
voltou `DUPLICATE` sem efeito novo (evidência na #388). Os passos abaixo
repetem a prova ou montam outro receptor.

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
   o Worker sair do ar. A chave vence na data escolhida ao criá-la (30 dias
   por padrão); vencida, o receptor responde 503 aos eventos de emissão (o
   `webhook.test` continua 2xx, porque não lê a API) até receber
   uma chave nova pelo mesmo `secret put`.
4. Depois do cadastro do passo 3 abaixo, `secret put
   FREECORPS_WEBHOOK_SECRETS` com `[{"version":1,"secret":"whsec_…"}]`, antes
   do teste sintético. Os segredos entram lidos do terminal, nunca de arquivo
   no repositório nem de argumento de comando.

Os logs de invocação ficam desligados no `wrangler.example.json`, porque
guardariam os cabeçalhos com a assinatura; o Worker só registra status e
código.

O receptor responde 204 com o código no cabeçalho `X-Receiver-Code` (`TEST`,
`APPLIED`, `DUPLICATE`, `STALE_VERSION`, `IGNORED`), 400 para assinatura ou
ambiente errados e 503 quando a API falha ou ainda não tem a versão do evento,
para a plataforma tentar de novo.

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
   `{ expectedGeneration }` e `Idempotency-Key`; são até três por entrega). A
   tentativa nova leva o mesmo `eventId` e `deliveryId`; o receptor responde
   2xx e não repete o efeito.

**Evidência**, junto da do passo 6: id do destino e eventos assinados, sem a
URL se ela for privada; da entrega de `issuance.authorized`, `eventId`,
`deliveryId`, geração e HTTP de cada tentativa, antes e depois do reenvio; e,
do receptor, eventos únicos e efeitos antes e depois, como na
evidência da #49. No Worker de referência, a consulta é
`d1 execute freecorpsnfe-webhook-receiver --remote --command "SELECT e.id, e.resource_version, e.secret_version, (SELECT group_concat(code)
FROM deliveries d WHERE d.event_id = e.id) AS attempts FROM events e; SELECT
state, version, effects FROM issuances"`, que devolve só ids, versões e
códigos.
Nunca o segredo, o cabeçalho de assinatura nem o corpo devolvido pelo
receptor.
