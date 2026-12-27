# Backup externo, D04

Este roteiro aplica a decisão D04 da [retenção](../plataforma/RETENTION.md#proposta-operacional-de-06102026).
A cada 12 horas, uma cópia cifrada do banco e do storage de `elated-possum-295`
vai para um bucket R2, fora do Convex, onde fica retida por 14 dias. As metas
internas são RPO de 24 horas e RTO de 24 horas. Não são SLA contratado.

A [ADR 0010](../adr/0010-guarda-em-camadas-e-custo-dos-planos.md), decisão 1,
manteve a cadência de 12 horas e reduz o custo com um banco quente menor.
Essa economia depende do [formato 2](#backup-incremental-formato-2): o
formato 1 exporta com `--include-file-storage`, e nele mover bytes do banco
para arquivos não reduz o snapshot. O plano ativo usa o formato 2. As cópias
cifram para dois custodiantes distintos, o substituto e o mantenedor, como a
D04 pede ([troca de custodiante](#troca-de-custodiante)); o aceite da
recuperação pelo segundo custodiante está na #178.

## Como funciona

O workflow `Offsite backup` (`.github/workflows/offsite-backup.yml`) tem três
jobs, `due`, `snapshot` e `check`. Todos executam
`scripts/backup/backup-offsite.mjs` com o plano `deploy/offsite-backup.json` e
o alvo de `deploy/platform-release.json`, cada um em VM efêmera do runner
`ubuntu-24.04` do GitHub. `fetch`, `check` e `rehearse` também leem snapshots
do formato 1, descrito abaixo.

### Disparo de hora em hora

O GitHub atrasa crons em horas e descarta parte dos disparos (#439, #666),
então o ciclo não depende de um horário fixo. O cron dispara aos 23 minutos
de cada hora, fora do início e da meia hora, quando o agendador fica mais
carregado. A cada disparo:

1. O job `due` lista as cópias no R2 com o token somente leitura, sem baixar
   nada, e mede a idade da cópia completa mais nova, a que tem manifesto e
   cifra. O resumo do run mostra essa idade.
2. Se ela está perto do fim do ciclo (`cadenceHours` menos um disparo), ou se
   não há cópia, o job `snapshot` roda. Senão, o disparo termina ali. Depois
   de uma tentativa cujo `check` abriu o alerta, o disparo seguinte espera
   algumas horas desde ela antes de tentar de novo. Assim uma falha que não se
   resolve sozinha não exporta a produção nem comenta no alerta a cada hora.
   O espaçamento conta da tentativa anterior, achada no histórico de runs do
   workflow (`actions: read`), e não da hora do relógio: os disparos reais
   quase nunca caem numa hora fixa. Se o histórico não responde, o disparo
   tenta sem espaçar, e o resumo do run mostra isso.
3. O job `check` roda depois de toda tentativa de `snapshot`, qualquer que
   seja o resultado, inclusive timeout, e também quando o `due` não termina
   com sucesso.

Com os disparos em dia, as cópias saem a cerca de 12 horas uma da outra,
abaixo do alerta. Um `snapshot` que falha ou um disparo descartado é repetido
no seguinte, sem esperar o próximo ciclo de 12 horas. O workflow roda um disparo por vez (grupo de
concorrência `offsite-backup`); um disparo novo substitui o que ainda espera
na fila, inclusive um disparo manual. Depois de um disparo manual, confira
com `gh run list --workflow offsite-backup.yml --limit 3` que ele não aparece
como cancelado; se aparecer, dispare-o de novo.

O disparo manual tem três opções: `auto` faz um disparo como o agendado,
`snapshot` força uma cópia seguida do `check`, e `check` confere a cópia
mais nova sozinho.

### Agendador parado

O `check` roda no mesmo agendador que dispara o backup: se o GitHub parar
de disparar, nenhum dos dois roda e nenhuma issue abre. O mantenedor aceitou
esse limite ([#677](https://github.com/freecorps/freecorpsNFE/issues/677)):
uma parada atrasa a cópia, não perde dados vivos, e as alternativas pediam um
serviço externo a mais (monitor do tipo dead man's switch) ou um token com
`Actions: write`, capaz de disparar também `deploy.yml`, `capture-fiscal.yml`
e `nfse-fiscal.yml`.

Uma parada aparece pela ausência de runs recentes em
`gh run list --workflow offsite-backup.yml --limit 20`. Enquanto ela durar,
dispare à mão (`gh workflow run offsite-backup.yml -f job=auto`) a cada
12 horas e confira a página de status do GitHub Actions. Em repositório
público, o GitHub desliga workflows agendados depois de 60 dias sem atividade
no repositório; reative-o pela aba Actions.

### Snapshot

O job `snapshot`:

1. Lê as variáveis do deployment. Das chaves de custódia, guarda só
   fingerprints SHA-256 com prefixo de domínio, nunca o valor.
2. Lê o SHA publicado em `/health`, exporta e confere o SHA de novo: o
   manifesto precisa nomear a revisão exata dos dados, porque a restauração
   publica esse `codeSha` antes de importar. Se houve publicação durante o
   export, repete só o export, algumas vezes e enquanto o job tem folga; sem
   um export limpo, falha, e um disparo seguinte tenta de novo. Uma publicação
   durante a cópia dos arquivos não reprova o backup
   ([formato 2](#backup-incremental-formato-2)).
3. Confere a integridade do export contra os metadados do Convex e exige que
   toda versão de chave usada por certificados exista no ambiente.
4. Cifra com `age` para os destinatários do plano e para uma identidade
   efêmera. Decifra com a efêmera para provar a cifra e a descarta.
5. Envia a cifra ao R2, confere e só então envia o `manifest.json`. Um
   manifesto presente marca uma cópia completa.

O plaintext existe só no diretório temporário do runner, removido ao final.
O runner não consegue decifrar cópias antigas: só os custodiantes têm as
identidades. Os objetos ficam em `elated-possum-295/snapshots/<início UTC>/`.
O manifesto não contém dados de documentos.

### Autenticação do manifesto

Os destinatários age são públicos: a cifra não prova quem produziu a cópia, e
o manifesto não vale como prova de origem só por estar no bucket.

O `snapshot` grava em cada manifesto o campo `authentication`, com um
HMAC-SHA256 dos demais campos. A chave sai por HKDF-SHA256 de
`BETTER_AUTH_SECRET` e `FNFE_WEBHOOK_MASTER_KEY`, com o rótulo
`fnfe-offsite-manifest:v1`. O job já lê essas variáveis do deployment para os
fingerprints, e os custodiantes já as guardam no cofre. Por isso nenhum
segredo novo foi criado. A chave e os valores ficam só na memória do
processo: não vão para o manifesto, para o recibo nem para o log.

O `fetch` e o `rehearse` leem o cofre antes de baixar a cifra e recusam o
manifesto sem `authentication` (`Manifesto sem autenticação`) ou com HMAC
divergente (`Manifesto com autenticação inválida`), antes de usar tamanho,
hash, objetos e digests. O recibo registra `manifestAuthentication: "verified"`.

O `check` não tem o cofre e não confere a autenticação. Ele continua sendo o
monitor de presença, prazo e integridade da cifra; um manifesto forjado passa
por ele. A recusa acontece na recuperação. A coleta por referências também
não confere: um manifesto forjado lá só acrescenta referências e faz reter
objetos, nunca apagar.

A rotação de `BETTER_AUTH_SECRET` ou `FNFE_WEBHOOK_MASTER_KEY` segue a regra
do cofre: o valor anterior fica guardado enquanto houver cópia retida que
dependa dele.

Um manifesto sem autenticação, gravado antes dela, só se recupera por decisão
explícita de um custodiante, com `--snapshot <id>` e
`--accept-unauthenticated <ciphertext.sha256>`, o hash da cifra conferido no
artefato `offsite-backup-snapshot-*` do run do Actions que a gerou. O script
recusa sempre um HMAC presente e divergente, e a flag só vale para `fetch` e
`rehearse`. Sem recibo do Actions, a cópia não tem prova de origem e não deve
ser restaurada.

O snapshot não contém código, variáveis de ambiente nem funções agendadas.
O código vem do `codeSha` do manifesto; as variáveis, da custódia separada.
As funções agendadas seguem o [roteiro de D05](../plataforma/RETENTION.md#prova-de-d05).

### Check

O job `check` roda logo depois de cada tentativa de snapshot, em outra VM do
GitHub, e não depende do sucesso dela. A perda de uma VM não impede o monitor.
Com um token R2 somente leitura, ele baixa a cifra do manifesto mais recente
para conferir tamanho e hash e alerta quando:

- o último backup íntegro passa do prazo de alerta, isto é, um ciclo falhou,
  ainda dentro do RPO;
- o snapshot mais novo não tem manifesto;
- existe cópia além da retenção, o que indica falha no lifecycle;
- o último backup íntegro passa de `warnAboveRatio` de `maxSnapshotBytes`,
  pela mesma estimativa que o preflight usa para recusar o próximo
  `snapshot`. No formato 1, a compressão do export do Convex pode
  subestimar o banco. O aviso chega enquanto o último backup ainda está
  dentro do RPO.

O `check` depende do mesmo agendador que o `snapshot`; veja
[agendador parado](#agendador-parado).

## Alerta

Uma falha do `check` abre a issue `Alerta: backup externo D04`, com o rótulo
`offsite-backup-alert` atribuído ao mantenedor, ou comenta na issue que já
estiver aberta. O texto lista os `problems` do recibo, para que um alerta novo
não se confunda com um aviso de capacidade ainda aberto. O próximo `check`
bem-sucedido fecha a issue. O GitHub também avisa por e-mail quem editou o
workflow por último quando um run agendado falha. Um `snapshot` que falha
sempre, por credencial ou export, gera esse e-mail e um comentário no alerta
a cada tentativa, com o espaçamento do [disparo](#disparo-de-hora-em-hora).

Ao receber o alerta:

1. Abra o run indicado e o recibo `offsite-backup-check-*`.
2. Confira o último run do `snapshot`. Uma publicação concorrente que o job
   não absorveu se resolve sozinha num disparo seguinte. Falha de credencial ou de export pede
   correção e depois um snapshot manual, que roda o `check` em seguida:
   `gh workflow run offsite-backup.yml -f job=snapshot`. Confira que o run
   não foi substituído por um disparo agendado (veja
   [Disparo de hora em hora](#disparo-de-hora-em-hora)).
3. Hash divergente ou snapshot sem manifesto: não apague nada. Preserve o
   objeto para investigação e gere outro snapshot.
4. Cópia acima da retenção: confira a regra de lifecycle do bucket.
5. Estimativa acima do limite de aviso: o backup continua válido, e o alerta
   se repete a cada `check` até haver decisão. Confira em
   `latestEstimatedBytes` do recibo o tamanho estimado e decida, por PR em
   `deploy/offsite-backup.json`, subir `maxSnapshotBytes` (até o teto do
   formato 2) ou reduzir o volume retido. Registre a capacidade aceita na
   #688.

Se o alerta não se resolver antes de 24 horas desde o último backup íntegro,
registre a violação do RPO na issue da entrega operacional afetada.

## Configuração única

Feita uma vez pelo mantenedor, com a participação do substituto nos itens
de custódia. Nenhum valor secreto entra no repositório, em issues ou em logs.

1. **Bucket.** Na conta `ceccd1846b474bb179054a3c2c4a6185`:

   ```sh
   wrangler r2 bucket create freecorpsnfe-offsite-backups
   wrangler r2 bucket lifecycle add freecorpsnfe-offsite-backups expire-14d elated-possum-295/snapshots/ --expire-days 14
   wrangler r2 bucket lock add freecorpsnfe-offsite-backups lock-14d elated-possum-295/snapshots/ --retention-days 14
   ```

   O lock impede que um token de escrita vazado apague as cópias retidas.

2. **Tokens R2 (API S3), escopo restrito ao bucket.** Crie um token
   `Object Read & Write` para o job `snapshot`, um `Object Read` para o
   `check` e um `Object Read` para cada custodiante, guardado fora do GitHub.
3. **Chave de deploy.** No painel do Convex, crie uma chave de produção
   exclusiva, chamada `offsite-backup`, que pode ser revogada sem afetar o deploy.
4. **Environment `offsite-backup`** no GitHub, restrito à `main`, com os
   secrets `CONVEX_DEPLOY_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
   `R2_READ_ACCESS_KEY_ID` e `R2_READ_SECRET_ACCESS_KEY`.
5. **Identidades age.** Cada custodiante instala o age v1.3.2 e gera a
   própria identidade no seu dispositivo:

   ```sh
   age-keygen -o freecorpsnfe-d04.key
   ```

   A identidade fica no cofre pessoal do custodiante, fora do GitHub, do R2 e
   do Convex. Cada um acrescenta a própria chave pública (`age1…`) em
   `recipients` de `deploy/offsite-backup.json`, por PR. O plano exige ao menos
   dois custodiantes distintos. A PR do substituto com a própria chave e o
   registro dele na issue da entrega registram o aceite da custódia.

6. **Custódia das chaves.** Guarde `BETTER_AUTH_SECRET`,
   `FNFE_WEBHOOK_MASTER_KEY` e `FNFE_PLATFORM_CERT_KEYS`, com todas as versões,
   em um cofre compartilhado só pelos dois custodiantes, separado do R2
   e do GitHub. Use o formato `.env`, que o `fetch` lê. Antes de rotacionar uma
   chave no Convex, atualize o cofre. Mantenha as versões antigas enquanto
   alguma cópia retida ou algum envelope depender delas, ou seja, por pelo
   menos 14 dias depois da última cópia que as usa.
7. **Primeira execução.** `gh workflow run offsite-backup.yml -f job=snapshot`,
   que roda o `check` em seguida. Confira os dois recibos.

### Troca de custodiante

A lista `recipients` só é usada ao cifrar um snapshot novo; `check` e `fetch`
não a comparam com as cópias existentes. Para trocar uma identidade, uma PR
substitui a entrada em `deploy/offsite-backup.json` e a lista esperada em
`scripts/backup/offsite-backup.test.ts`. Os snapshots seguintes cifram para os
novos destinatários. As cópias anteriores continuam legíveis só pelas
identidades antigas até expirarem; guarde a identidade substituída até lá e
destrua-a depois. No formato 2, os objetos são permanentes: veja o
[gate de ativação](#gate-de-ativação-e-retenção-de-objetos).

### Custo

O R2 cobra armazenamento e operações, não saída. O tamanho real de cada cópia
fica no recibo do `snapshot`, em `ciphertext.bytes`; multiplique pelo número
de cópias retidas para estimar o volume. Os três jobs rodam no runner padrão
do GitHub, gratuito em repositório público.

O custo também inclui a origem: leitura do banco e dos arquivos, geração e
download do ZIP no Convex a cada cópia, mais as repetições de um snapshot que
falhou. A saída gratuita do R2 não elimina essas cobranças. Confira a
[comparação de custos e hipóteses](../plataforma/PLATFORM-COSTS.md#estoque-lógico-banco-físico-e-backup)
antes de definir cotas comerciais. `maxSnapshotBytes` vem do plano
(`deploy/offsite-backup.json`); o formato 1 tem teto próprio, menor
(`scripts/lib/offsite-backup.mjs`). O preflight mede o banco por páginas,
soma os arquivos e uma reserva e recusa a exportação acima desse limite. No
formato 1, partes de exports dos clientes também entram no snapshot.
Confira o tamanho, a duração e a fatura e registre a capacidade aceita na #688.

## Recuperação após perda do host

O custodiante precisa só do token R2 de leitura, da própria identidade age e
do cofre de chaves. Não precisa de acesso ao Convex de origem. Use Bun 1.4.0,
que executa o módulo TypeScript do cofre de certificados, e o age no `PATH`
(ou `AGE_BIN`).

```powershell
$env:R2_ACCESS_KEY_ID = "<token de leitura>"; $env:R2_SECRET_ACCESS_KEY = "<segredo>"
bun scripts/backup/backup-offsite.mjs fetch --out C:/recuperacao/d04 --identity C:/cofre/freecorpsnfe-d04.key --custody C:/cofre/custodia.env
```

Com notas na camada fria, defina também o token de leitura do bucket frio
([documentos frios](#documentos-frios-da-adr-0010)).

O `fetch` escolhe o manifesto mais recente, ou o informado em
`--snapshot <início UTC>`. Ele lê o cofre, confere a
[autenticação do manifesto](#autenticação-do-manifesto), a cifra, decifra, confere o plaintext,
o CRC e o digest de cada tabela e o hash de cada arquivo. Também confere a
custódia contra os fingerprints, abre todos os envelopes de certificado e
todos os segredos de webhook. Se qualquer verificação falhar, apaga o que
decifrou. O diretório precisa estar vazio e fora do checkout.

Para restaurar em um deployment novo:

1. Faça checkout do `codeSha` do recibo e publique o backend nesse SHA.
2. Configure as variáveis conforme [instalacao-propria.md](instalacao-propria.md) e
   [deploy-producao.md](deploy-producao.md), com as chaves do cofre, `FNFE_CRONS=off` e
   `WEBHOOK_MODE=disabled`. Não grave `FNFE_CAPTURE_FISCAL`,
   `FNFE_CAPTURE_TRANSPORT`, `FNFE_CAPTURE_NFSE_FISCAL`, `FNFE_CAPTURE_NFSE_TRANSPORT`
   nem `FNFE_MANIFEST_FISCAL`, mesmo que a custódia ou o deployment de origem
   as tenham (veja o motivo abaixo).
3. Confira que as cinco estão ausentes, com a chave de deploy do deployment
   restaurado só na sessão (Git Bash):

   ```sh
   cd platform
   export CONVEX_DEPLOY_KEY='<deployment restaurado>|…'   # colar, sem gravar em arquivo
   bunx convex env list | grep -E '^FNFE_(CAPTURE_(NFSE_)?(FISCAL|TRANSPORT)|MANIFEST_FISCAL)='
   ```

   Esperado: nenhuma linha, e o `grep` termina com código 1. Se aparecer
   alguma, remova-a com `bunx convex env remove <nome>` e repita a conferência.

4. Importe com `convex import --replace <snapshot.zip>`, conferindo o alvo.
5. Antes de abrir o acesso, confira de novo, com a deploy key do passo 3:
   `bunx convex run operatorSummary:deployment` no deployment restaurado
   responde `captureFiscal` e `nfseCaptureFiscal` em `"disabled"`. Qualquer outro valor
   (`enabled`, `halted`) quer dizer que uma das variáveis voltou; volte ao
   passo 3.
6. Siga o [roteiro de D05](../plataforma/RETENTION.md#prova-de-d05) antes de liberar o acesso;
   os [passos depois do restore](../plataforma/RETENTION.md#encerramento-implementado-d01)
   rearmam os prazos, inclusive o vencimento dos certificados.
   Um run do arquivo econômico no snapshot segue o
   [arquivo econômico](arquivo-economico.md#backup-e-recuperação-da-plataforma).
7. Apague o diretório de recuperação.

**Por que sem as variáveis da captura.** O banco do site tem captura real
de NF-e ([ADR 0007](../adr/0007-captura-fiscal-no-site.md)): empresas
liberadas, streams com checkpoint e A1 de clientes no cofre. Com as
variáveis, o deployment restaurado consultaria a Receita para os mesmos CNPJs
junto com o site:

- as consultas dos dois somam no mesmo CNPJ e levam a 656, que bloqueia a
  distribuição por uma hora para todos os sistemas da empresa
  ([656](captura-fiscal.md#656-e-esperas));
- cada deployment parte do próprio checkpoint, e o restaurado está atrasado
  em relação ao site. Os NSUs lidos por um não aparecem no outro, e a fila
  da empresa fica dividida entre dois bancos, sem um que tenha tudo.

Sem `FNFE_CAPTURE_FISCAL`, as empresas liberadas valem como desativadas no
restaurado, e o que já foi capturado continua legível e exportável. Sem
`FNFE_CAPTURE_TRANSPORT`, nenhuma consulta sai.

Ligar a captura num deployment restaurado só faz sentido quando ele
substitui o site, e é decisão do mantenedor, depois de
confirmar que o deployment de origem não consulta mais a Receita: fora do
ar, ou com as variáveis removidas lá. Depois, siga
[ligar de novo](captura-fiscal.md#depois-do-corte-por-variável) e confira
cada empresa liberada. Esse caminho não foi ensaiado: o snapshot não traz as
funções agendadas, e ninguém conferiu se as capturas ativas no restaurado
voltam a consultar sozinhas.

Trocar o alvo de produção é uma mudança de `deploy/platform-release.json` e
passa por PR.

## Ensaio de perda do host

Este é o ensaio de recuperação independente da #178. Deve ser executado por um custodiante,
preferencialmente o substituto, em uma máquina sem acesso ao Convex de origem:

1. Crie um destino vazio no SHA do snapshot e suba-o:

   ```powershell
   bun run worktree:create test/d04-ensaio --from <codeSha> --app platform
   cd ../freecorpsNFE-worktrees/test-d04-ensaio; bun run dev
   ```

   O worktree sobe com `APP_ENV=development`, perfil em que a captura do
   site não consulta a Receita. Não grave nele `FNFE_CAPTURE_FISCAL` nem
   `FNFE_CAPTURE_TRANSPORT`.

2. Do checkout principal, com o token R2 de leitura:

   ```powershell
   bun scripts/backup/backup-offsite.mjs rehearse C:/Users/<você>/freecorpsNFE-worktrees/test-d04-ensaio --identity <identidade> --custody <cofre.env>
   ```

   O ensaio faz o `fetch` completo e recusa um destino em outro SHA, com crons,
   fora de `development` ou com dados. Importa o snapshot, aplica as chaves da
   custódia, exporta o destino de novo e compara o digest de cada tabela e de
   cada storage com o manifesto. O recibo `.ci-results/offsite-backup/rehearse.json`
   registra o RPO (idade do snapshot no início) e o RTO (do download até a
   última comparação) contra as metas de 24 horas.

3. Entre no console do destino (`http://localhost:<porta>`) com uma conta real
   e confira documentos, downloads e certificados. O login é manual e fica
   registrado no recibo como pendente até essa conferência.
4. O destino contém dados reais de produção. Remova-o com
   `bun run worktree remove test/d04-ensaio` assim que terminar.
5. Arquive somente o recibo sanitizado e o resultado do login, em
   `docs/v1.0/evidence/178/` quando for a prova do segundo custodiante (veja o
   roteiro e os modelos) ou em
   `docs/v1.0/evidence/51-offsite/` nos demais ensaios. Registre o aceite do
   mantenedor na #178. A prova do segundo custodiante atualiza também a
   entrada `restore-second-custodian` de `deploy/receipts.json`
   ([Recibos](recibos.md#registrar-um-recibo)).

O RTO do ensaio não inclui criar um deployment de nuvem, publicar o código e
apontar os domínios. Registre esses tempos à parte se o ensaio usar um
deployment de nuvem.

## Limites

- O agendador do GitHub é o único gatilho do ciclo, e o `check` depende dele.
  O disparo de hora em hora tolera atrasos e descartes isolados. Uma parada
  do agendador atrasa a cópia sem alerta, limite aceito em
  [agendador parado](#agendador-parado).
- O formato 1 lê o export inteiro em memória e tem teto menor que o formato
  2, que processa ZIP, arquivos, cifra e JSONL em fluxo e ordena em disco.
  O ensaio local da #688 não prova o teto do formato 2 nem o runner hospedado.
- O monitor confere a cópia cifrada, não a decifra nem confere a
  autenticação do manifesto. Só a recuperação e o ensaio periódico comprovam
  a origem do manifesto e que as identidades e o cofre continuam válidos.
- Uma rotação de chave no Convex sem atualizar o cofre não dispara alerta.
  Depois de qualquer rotação, execute `fetch` contra o snapshot seguinte.
- A cópia é **um objeto em um bucket R2**. Os dois custodiantes têm meios de
  decifrar a mesma cópia; isso não representa duas cópias independentes.

## Backup incremental, formato 2

O `snapshot` usa formato 2 quando `deploy/offsite-backup.json` contém
`incremental.version: 2`. Cadência, janela, alerta e metas são os mesmos do
formato 1, e migrar não apaga snapshots do formato 1 nem altera sua retenção.

No formato 2, o banco vai num ZIP cifrado próprio, sem os arquivos, e cada
arquivo imutável é cifrado com age e enviado uma vez por SHA-256 e conjunto
de destinatários, em `<deployment>/objects/<hash-dos-destinatários>/<sha256>.age`,
com uma prova em `.json` que não contém IDs de clientes nem metadados
fiscais. Uma troca de destinatários cria outro namespace, para não reutilizar
uma cifra inacessível ao novo custodiante. Repetições conferem a cifra
armazenada e reutilizam o objeto. PUT condicional impede sobrescrita; objeto
sem prova após interrupção exige reconciliação por custodiante, sem
substituir o objeto por tentativa.

Regras que o código não deixa óbvias:

- O preflight soma banco (pelas consultas administrativas paginadas, com
  Better Auth, rate limiter e filas montadas), arquivos retidos e reserva, e
  recusa acima de `maxSnapshotBytes`. Escritas concorrentes ainda podem
  crescer depois da medição; os limites também são conferidos ao extrair,
  copiar e reconstruir.
- Os arquivos são copiados antes do export, para cobrir deleções durante
  ele. As referências autoritativas vêm das tabelas do snapshot; arquivo
  novo é resolvido por `backupInventory:resolve`, e um que desapareceu sem
  cópia comprovada faz a execução falhar sem publicar o manifesto. Um teste
  exige cobertura de todos os campos `v.id("_storage")` e de todos os
  componentes montados. Blobs sem dono identificado são conservados.
- Os arquivos copiados continuam válidos quando há publicação antes do
  export: o conteúdo de um ID do storage nunca muda, e as referências saem do
  export, não do inventário. A exceção é a publicação, posterior
  ao checkout do job, que muda o que o backup sabe inventariar (campo de
  storage, componente ou tabela fria): o job poderia não ver uma referência
  nova. Nesse caso ele falha antes de exportar, e um disparo seguinte já
  parte do código novo. Produção atrás do checkout não reprova, para que um
  deploy que falhou não pare o backup.
- Todos os IDs, hashes, tamanhos, tipos MIME e `_creationTime` dos arquivos
  ficam em `_storage/documents.jsonl`, dentro do ZIP do banco. Nenhum
  original fiscal é transformado.
- No banco destinado ao restore, exportações `running` ou `succeeded` viram
  `expired` (`BACKUP_REGENERATE_EXPORT`), `exportTickets` fica vazio e
  `capacityAccounts` volta para `ready=false`. **É obrigatório reconciliar o
  estoque de capacidade antes de reativá-lo.**
- O manifesto é publicado por último, depois de conferir cada objeto
  referenciado, e sai [autenticado](#autenticação-do-manifesto) como no
  formato 1.

O preflight e a resolução de referências não são uma transação com o
snapshot Convex. A garantia é de completude verificada: uma corrida que
impede obter bytes e metadados impede a publicação, e o disparo seguinte
tenta de novo. A cópia de origem é incremental, mas o monitor continua lendo
todos os objetos referenciados no R2.

### Gate de ativação e retenção de objetos

O plano só aceita `incremental` com os três campos abaixo:

```json
{
  "version": 2,
  "blobPrefix": "<deployment>/objects/",
  "retentionConfigured": true
}
```

`retentionConfigured` registra uma configuração operacional conferida, não
a cria. Antes de marcá-lo, o responsável precisa provar:

- O lifecycle de 14 dias alcança apenas `<deployment>/snapshots/`. Nenhuma
  regra de expiração por idade alcança `objects/`; o mesmo original pode
  permanecer referenciado durante anos. Não copie a regra do ZIP para ele.
- Os objetos permanecem protegidos contra sobrescrita e exclusão durante
  **toda** a vida de cada referência retida. Um lock de 14 dias contado da
  criação do objeto é insuficiente para um objeto reutilizado meses depois.
- A coleta por referências está configurada e sob controle do operador.
  Só pode remover um objeto depois de não existir referência no banco vivo,
  em arquivo econômico sob guarda ou em qualquer snapshot ainda retido,
  sem execução de backup concorrente. Snapshot incompleto, inventário
  incompleto ou retenção legal pendente impede coleta. O encerramento de
  organização não autoriza apagar um objeto compartilhado por outra.
- Rotação de custodiantes preserva identidades antigas enquanto objetos ou
  snapshots retidos dependerem delas, ou recifra e prova sua recuperação
  antes de aposentar a chave. O prazo de 14 dias sozinho não vale para
  objetos permanentes.

No bucket ativo, a regra `lock-permanent-objects`, indefinida, protege
`elated-possum-295/objects/`, e o lifecycle expira só `snapshots/`. O
`maxSnapshotBytes` do plano ativo foi decidido pelo mantenedor para cobrir os
arquivos do plano Grande com folga para o banco. Guardar objetos
indefinidamente sem coleta também não cumpre a política de retenção.

### Coleta manual por referências

`bun run backup:collect` simula a seleção. Só imprime contagens e o hash do
plano; não grava recibo local. O comando usa o deployment padrão da
plataforma e o bucket do plano versionado.
Precisa do acesso administrativo Convex e do acesso S3 de leitura/escrita
ao bucket. Mesmo a simulação cria e remove um lease remoto de controle.

O inventário considera todo o storage vivo, de todas as organizações,
todos os snapshots ainda presentes, inclusive formato 1 e snapshots mais
velhos que 14 dias, e os pacotes de arquivo econômico referenciados. A
identidade `--identity <arquivo>` é necessária para decifrar snapshots do
formato 1 e pacotes frios. O executor lê os metadados originais desses
pacotes, mesmo quando o catálogo quente já foi compactado. Temporários
decifrados ficam fora do checkout e são removidos ao terminar.

Um hash referenciado conserva suas cópias em todos os namespaces de
custodiantes. Só vira candidato um par cifra/prova íntegro, sem qualquer
dessas referências e com ambos os objetos há pelo menos 14 dias no R2.
Retenção legal ativa bloqueia toda a coleta, independentemente da
organização. Arquivo em movimentação, paginação incompleta, snapshot sem
manifesto/cifra, backup atrasado ou objeto sem prova também bloqueiam.
`snapshots/`, `cold/` e os arquivos do Convex nunca são apagados pelo coletor.

Antes de aplicar, publique o executor com o lease e espere terminar qualquer
job iniciado por uma versão anterior. Combine uma janela de manutenção,
pause o deployment no painel Convex e mantenha-o pausado até a conclusão.
Não execute importações, alterações de lock/lifecycle ou ferramentas antigas
de backup durante essa janela. A pausa interrompe as funções da aplicação;
por isso a coleta não tem cron nem pausa a produção automaticamente.

```sh
bun run backup:collect --identity <arquivo>
bun run backup:collect --identity <arquivo> --apply <hash-da-simulacao>
```

A aplicação exige ainda `CLOUDFLARE_API_TOKEN` com permissão para editar a
configuração R2 do bucket. Credenciais entram pelo ambiente/cofre, nunca
por argumento ou documentação. A simulação não exige esse token. Uma
mudança de referências, objetos ou snapshots invalida o hash revisado.

Snapshot e coleta usam o mesmo lease condicional por bucket, em
`__fnfe_backup_maintenance__/lease.json`. Ele não expira automaticamente:
um processo lento ou interrompido não pode disputar a coleta com outro
executor. A coleta verifica o estado pausado antes do inventário e antes
de cada exclusão. As consultas administrativas de sistema continuam
disponíveis durante a pausa.

O coletor adiciona locks indefinidos para os prefixos dos objetos retidos,
relê a configuração e só então retira temporariamente o lock amplo de
`objects/`. Para cada chave retida, usa o menor prefixo que não cobre nenhum
candidato. Se a mesma chave aparecer nos dois grupos, a coleta para antes de
alterar os locks. Outras regras do bucket são preservadas. Se forem
necessárias mais regras do que o R2 admite, nenhuma exclusão começa. Após
excluir os pares e confirmar sua ausência por HEAD, restaura e relê a
configuração original antes de liberar o lease. As regras seguem a semântica
de [Bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/).

**Interrupção exige reconciliação.** Se o processo morrer, ou a restauração
do lock não puder ser confirmada, o lease permanece e bloqueia novos
snapshots/coletas. Confirme que o executor terminou, restaure primeiro o
lock indefinido amplo do prefixo, confira os objetos parcialmente removidos
e só então retire as regras `fnfe-gc-retained-*` e o lease. Não remova o
lease apenas por sua idade. Falha entre exclusão da cifra e da prova deixa
um par incompleto e impede nova coleta até essa reconciliação. Nunca apague
um remanescente sem refazer o inventário e investigar a interrupção.

### Recuperação e prova do formato 2

Os comandos `fetch` e `rehearse` são os mesmos. O `fetch` baixa e decifra o
banco e cada objeto necessário, confere hashes, tamanhos e metadados e monta
um ZIP Convex ZIP64 com os **IDs originais** em `_storage/<id>`. Dois IDs com
os mesmos bytes compartilham um objeto R2, mas voltam como duas entradas do
ZIP. O ZIP é importável pelo procedimento já descrito e não precisa da
origem para ser reconstruído. Falha remove os temporários decifrados e o ZIP
incompleto. R2, retenção remota e atendimento do RTO não têm prova fora do
ensaio de perda do host.

Exports `uniform` distinguem int64 e float64 pela representação numérica. O
preparo preserva os tokens originais, inclusive campos aninhados. O digest
canônico compara tipos e valores sem depender da ordem das chaves e exclui
apenas `internalId` de `_storage`, localizador transitório acrescentado pelo
export.

Na reexportação, o Convex pode acrescentar uma extensão ao ID do arquivo; a
conferência procura primeiro o nome exato e depois o nome com extensão. Para
medir essa conferência localmente, rode `bun run bench:backup --base HEAD 10000`
(ou `--locks`, para o cálculo dos prefixos de lock da coleta). Use uma
revisão local de confiança no lugar de `HEAD`, pois o comando executa os
módulos das duas versões.

### Arquivo econômico e catálogo frio

Os pacotes e os catálogos compactados do
[arquivo econômico](arquivo-economico.md) entram no manifesto do formato 2 em
`coldArchives` e são dependências permanentes do backup; a conferência, a
recusa durante uma movimentação e a recuperação estão em
[backup e recuperação da plataforma](arquivo-economico.md#backup-e-recuperação-da-plataforma).
O prefixo `cold/` fica fora do lifecycle de snapshots.

### Documentos frios da ADR 0010

Os objetos da [camada fria](camada-fria.md) ficam fora do export e são
dependência do backup, como os pacotes do arquivo econômico. O manifesto do
formato 2 leva `coldDocuments`, com o bucket, a contagem e o SHA-256 da lista
ordenada dos objetos (versões e originais frios); um backup sem nota fria não
tem o campo. A publicação confere por HEAD que cada objeto existe com o
tamanho registrado, e falha sem `coldTier.bucket` no plano. A recuperação
recalcula a lista a partir do banco restaurado, exige o mesmo digest e relê
cada objeto conferindo o SHA-256.

Os dois passos leem o bucket frio com `R2_COLD_READ_ACCESS_KEY_ID` e
`R2_COLD_READ_SECRET_ACCESS_KEY`; sem elas, usam as credenciais R2 do próprio
passo, que então precisam de leitura no bucket frio. Na recuperação manual,
defina as duas junto com as credenciais do backup. Ninguém deve apagar um
objeto frio fora da fila de expurgo da guarda (`coldObjectDeletions`).
