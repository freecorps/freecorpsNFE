# Certificados da plataforma

O aceite técnico consolidado reúne as provas de
cofre, recuperação de chaves e mTLS controlado. Não equivale à prova fiscal
da #50, cujo aceite exige evidência da fonte no [roteiro fiscal autorizado](CAPTURE.md#execução-fiscal-manual-da-50).

Contrato da proteção de certificados, B06/F07. Decisão registrada antes da implementação na
[ADR 0003](../adr/0003-cofre-de-certificados-da-plataforma.md).
`platform/convex/certificates.ts` mantém o estado; `certificateWorker.ts`
recebe e valida o material no Node. O cofre legado permanece separado.

## Acesso e estados

Proprietários e administradores enviam, substituem, desativam e reempacotam
certificados de empresas declaradas. Metadados exigem acesso atual à empresa,
inclusive em assinaturas abertas. Demonstração não recebe credenciais. API
keys não administram o cofre; operações consumidoras usam suas concessões.

O console envia PFX/senha à action autenticada. O servidor limita o tamanho
do PFX e da senha antes de reservar a versão, para que a recusa não apareça no
histórico, e a taxa de reservas por organização. O envio exige login
por senha recente (`RECENT_LOGIN_REQUIRED`, [Organizações](ORGANIZATIONS.md)).
Persistência contém apenas envelope cifrado e metadados; nenhuma URL de
storage expõe PFX. Tarefas agendadas recebem somente IDs. Arquivo/senha saem
do formulário ao enviar ou sair, sem localStorage/sessionStorage.

`uploading` passa a `validating` após cifrar. A action Node confere senha,
chave privada correspondente, prazo, uso de assinatura/autenticação de
cliente, tamanho mínimo da chave RSA e CNPJ completo no OID `2.16.76.1.3.3`.
O valor desse `otherName` é aceito nos tipos do DOC-ICP-04 e também como
`UTF8String` ou `IA5String`. CN não prova identidade. As iterações de
derivação de chave do PFX têm teto, inclusive nos bags que só aparecem depois
de decifrar o conteúdo, para que um PFX hostil não prenda a action.
Validação offline não comprova cadeia ICP-Brasil nem consulta CRL/OCSP.
Ativação fiscal real continua na validação fiscal real e captura NF-e.

Uma validação aceita torna o certificado `active` e o anterior `replaced`.
Um envio inválido mantém o anterior ativo. Versões são crescentes; só o
envio mais recente pode ativar. Validação atrasada ou perda da permissão do
autor resulta em `rejected`. Envio incompleto é rejeitado depois de um prazo
curto e seu envelope removido. O vencimento materializa `expired` e a
desativação, `revoked`; os dois apagam o envelope na mesma transação, sem
carência, e preservam metadados e auditoria. O envelope do certificado
substituído fica retido até o vencimento dele, a desativação explícita ou o
encerramento da organização, o que vier primeiro; vencer não muda o estado
`replaced` (prova: `platform/convex/certificates.test.ts` › "o vencimento apaga
o envelope do ativo e do substituído, preserva o histórico e não toca nos outros (#1502)"). O encerramento da organização revoga todos os certificados dela no
início da janela de exportação, inclusive substituídos, vencidos e em validação (prova:
`platform/convex/certificates.test.ts` › "closing the organization revokes its certificates at the start of the export window, and only its own (#1364)").
Backups anteriores conservam cópias conforme a retenção operacional.

Empresa arquivada (#1040) recusa envio novo com `COMPANY_ARCHIVED`. Um envio já
reservado termina a validação, e desativar e reempacotar continuam permitidos.

## Operações e transporte

Operações consumidoras passam `certificate: { id, version }` à reserva B05.
Claim, resposta, checkpoint, publicação e retry revalidam esse vínculo e as
permissões. `transportWithCertificate` verifica também antes e depois da
chamada. Expiração bloqueia uso mesmo antes do job agendado executar.
Revogação não varre operações: o executor pausa a operação ao encontrar o
impedimento. Chamadas externas iniciadas não são desfeitas; resultados antigos
não atualizam a geração corrente. A exceção é a ciência, cujo retorno pertence
ao envio e é guardado mesmo sem a geração corrente. Reconciliação fiscal pertence à captura NF-e.

O HTTPS recebe destino/CA do servidor, exige origem permitida, DNS público
fixado ao socket, identidade TLS do host, TLS 1.2 ou superior e certificado
de cliente. Não segue redirects. Headers, resposta e duração total, DNS
incluído, têm limite padrão e máximo configurável. Erros são sanitizados. Buffers controlados são zerados
em `finally`; strings/copias internas do V8/OpenSSL não têm apagamento garantido.

PFX com cifras antigas pode passar na validação e ser recusado pelo leitor
PKCS#12 nativo do OpenSSL 3. Para manter a mesma compatibilidade, o transporte
usa o parser limitado da validação para extrair chave e cadeia em memória,
confere o par e cria um contexto TLS nativo. Não habilita providers legados
nem desliga a validação do servidor. O cofre mantém os bytes originais;
buffers PEM temporários são zerados após criar o contexto. A prova em Node
cobre mTLS com PFX AES e RC2 sintéticos, inclusive os caminhos negados.

## Chaves, auditoria e recuperação

`FNFE_PLATFORM_CERT_KEYS` é um secret JSON com `active` e `keys`, mapa de
versões para chaves aleatórias de 32 bytes em hexadecimal. O worktree gera
material exclusivo. Formato 1 usa AES-256-GCM com nonce de 12 bytes e tag de
16 bytes: chave de dados aleatória por certificado/versão, protegida pela
mestra, mais PFX e senha cifrados separadamente. Todos os blocos autenticam
organização, empresa, ID, versão e finalidade; a chave protegida autentica
também a versão mestra. Contexto divergente e adulteração são recusados.

Para girar a mestra, adicionar uma versão ao secret, manter as anteriores e
mudar `active`. `certificateWorker.rewrap`, chamado por gestor autenticado,
reprotege a chave de dados sem abrir PFX/senha nem mudar a versão fiscal, com
limite por minuto e organização (`REWRAPS_PER_MINUTE`).
O commit verifica revisão esperada para não ressuscitar material revogado.
Substituir o certificado exige novo upload e invalida o vínculo antigo.

`certificateAudit` registra ator, organização/empresa, ação, resultado,
versão fiscal, versão mestra disponível e operação no transporte. Não contém
corpo remoto, PFX, senha ou material de chave.

O uso no transporte tem uma ação por finalidade: `transport` na captura NF-e,
sob a política `FNFE_FISCAL_PROOF`; `nfse-transport` na emissão NFS-e em
produção restrita; `nfse-production` na emissão NFS-e na produção fiscal;
`nfse-probe` na verificação de mTLS feita por operador; `nfse-adhesion` e
`nfse-adhesion-production` na leitura automática da adesão do município no
ADN ([ISSUANCE.md](ISSUANCE.md#adesão-do-município)); `manifest-production` na
[Ciência da Operação](CAPTURE.md#ciência-da-operação-590), que grava também uma
linha `registered` com o `protocol` do evento e não conta no teto horário da
captura.
As políticas não se cruzam e o orçamento da prova de captura só conta
`transport`. A política da emissão está em
[ISSUANCE.md](ISSUANCE.md#política-do-cofre-na-emissão).

Roteiro de recuperação:

1. Custodiar versões mestras separadamente dos snapshots, com acesso restrito.
2. Restaurar banco e contexto original em alvo descartável, com integrações,
   crons e operação fiscal desligados.
3. Repor todas as versões exigidas pelo snapshot antes de abrir envelopes.
4. Conferir bytes/fingerprint sintéticos; testar falta de chave, versão errada
   e contexto adulterado, sempre com falha explícita e sem segredo no erro.
5. Rodar `retentionRecovery:recover` ([roteiro](RETENTION.md#encerramento-implementado-d01)):
   o snapshot não traz o agendamento que grava `expired`. O uso já é recusado
   pela validade, conferida na hora, mas sem este passo o estado continuaria
   `active`, e o envelope do vencido, que o backup trouxe de volta, ficaria no
   cofre (prova: `platform/convex/retentionRecovery.test.ts` › "depois de um
   restore, rearma o vencimento dos certificados e encerra o que venceu entre o backup e o restore").
6. Reempacotar sob nova mestra. Só retirar versões sem dependentes atuais
   **e sem backups retidos que ainda precisem delas**.

Exportação comum de documentos exclui certificados/chaves. A proteção de certificados prova
recuperação criptográfica; snapshot, relações, RPO/RTO e custódia pertencem ao [restore](../operacao/restauracao.md).

O [ensaio de restauração](../operacao/restauracao.md) usa banco e storage locais reais, duas
versões de mestra e custódia separada. As actions leem o conjunto por
`currentCertificateKeyring()` a cada operação: no runtime Node local, uma
referência de módulo ao objeto `env` gerado pode preservar valores anteriores
à rotação. O helper consulta o `process.env` atual sem alterar código gerado.

### Envelopes de antes da #1502

Até a #1502, o vencimento não apagava o envelope. O certificado que já tinha
vencido, ou que foi substituído, só o perde quando alguém roda a recuperação de
prazos uma vez no deployment. Ela anda em lotes e pode ser repetida. De
`platform/`, com o alvo conferido como em
[Migrações](../operacao/migracoes.md#rodar):

1. Conte: `bunx convex run retentionRecovery:inspect '{"phase":0,"cursor":null}' --deployment <deployment>`,
   seguindo `next`. `missing` da fase `certificates` conta os envelopes de
   vencidos e os prazos sem job.
2. Rode `retentionRecovery:recover` com `{"phase":0,"cursor":null}`.
3. Repita a contagem: `missing` de `certificates` precisa dar zero.

## Reprodução

```powershell
bun x vp test run platform/convex/lib/certificateCrypto.test.ts platform/convex/certificates.test.ts
bun build scripts/fiscal/prove-certificate-transport.ts --target node --outfile .ci-results/77/local-tls.mjs
node .ci-results/77/local-tls.mjs
node --experimental-strip-types apps/console/e2e/certificates.mjs
```

`scripts/fiscal/prove-certificates-hosted.ts`, compilado para Node, usa um dev
isolado com expiração e endpoint sintético via [túnel TCP Pinggy por SSH](https://pinggy.io/docs/usages/),
sem terminar TLS no relay. Usa o OpenSSH instalado, sem credenciais pessoais.
Recusa produção e todo deployment compartilhado antes de escrever, exige árvore
limpa, publica o SHA e desliga a origem da prova ao terminar. Descritor
`hosted-target.json`, deploy key `hosted.env` e arquivo `known_hosts` ficam em
`.ci-results/77`, ignorada pelo Git; o arquivo com os segredos da prova é
apagado assim que o `env set` termina. Não copiar a pasta inteira para
evidências.
