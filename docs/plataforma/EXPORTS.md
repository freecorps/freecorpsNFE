# Exportação privada de documentos

A exportação privada reúne documentos NF-e, versões publicadas, itens, eventos e bytes
originais. O mesmo mecanismo gera o [lote de XMLs das NFS-e de uma
competência](#lote-de-xmls-das-nfs-e-por-competência), com formato próprio.
É uma operação de leitura, disponível mesmo sem plano ativo ou
com a cota comercial esgotada. O backup operacional inclui outras tabelas e
envelopes cifrados e segue [o roteiro de recuperação](../operacao/restauracao.md).

## Escopo e autorização

No console, proprietários e administradores podem solicitar a organização
inteira. Qualquer membro com leitura atual de um documento (acesso à empresa e
papel de leitura) pode exportar aquele documento; a exportação pertence ao
projeto do console ([ADR 0005](../adr/0005-console-sem-projeto.md)). A API aceita exportação de um
documento com `documents:read`, empresa e ambiente concedidos à chave.
Exportações pertencem ao solicitante.

No site, `production` existe só para as empresas com a captura de NF-e
([liberação fiscal](CAPTURE.md#liberação-fiscal-no-site)), a captura de NFS-e
([ADR 0018](CAPTURE.md#liberação-da-captura-nfs-e-adr-0018)) ou a emissão real
([ISSUANCE.md](ISSUANCE.md#liberação-da-emissão-real)) liberada ou já
desativada: desativar mantém a leitura e a exportação do que ficou guardado. A
chave de produção exporta documentos dessas empresas; ela só é criada depois
de uma das liberações, e quais chaves anteriores cada uma revoga está em
[PROJECTS.md](PROJECTS.md#projetos-no-painel). A exportação da
organização em `production` lê só essas empresas e é recusada com
`ENVIRONMENT_DENIED` quando nenhuma empresa da organização está nesse estado.
`exports.environments` devolve ao console os ambientes que o gestor pode
escolher. A geração e cada download conferem de novo o ambiente da empresa.
Outra chave, mesmo no mesmo projeto, não herda sua exportação; deve solicitar
uma própria.

O servidor guarda a identidade do solicitante e as versões de acesso da
associação, projeto e concessão. A geração, publicação, consulta de partes
e cada acesso ao download revalidam esses vínculos. Uma revogação seguida de
nova concessão não ressuscita arquivos antigos. Mudar de organização desmonta
a tela e interrompe downloads em andamento no console.

Numa organização encerrada, só a exportação da organização inteira continua
disponível, por 30 dias, a proprietários e administradores. Chaves de API e
exportações por documento deixam de funcionar no encerramento. Ao fim da
janela, as exportações e seus arquivos são excluídos com as demais classes
elegíveis; ver [Retenção](RETENTION.md#encerramento-implementado-d01).

Numa organização em arquivo econômico, o Proprietário pede a exportação
assistida ao suporte ([ADR 0009, §7](../adr/0009-custodia-fria-de-organizacoes-abertas.md#7-consulta-somente-leitura-enquanto-arquivada)).
Ela tem este mesmo formato, gerado pelo mesmo código a partir do pacote
restaurado num deployment isolado, e chega como uma exportação da
organização em nome do Proprietário, com o mesmo ticket e o mesmo prazo.
Enquanto a organização está arquivada, a lista, as partes e o ticket servem
só a essa exportação; pedir uma nova pelo console continua recusado com
`ORGANIZATION_ARCHIVED`. A Freecorps paga as partes e o download, fora da
capacidade e da cota da organização. O procedimento, a regra de frequência do
pedido do Proprietário e a exceção do pedido de titular estão no
[arquivo econômico](../operacao/arquivo-economico.md#exportação-assistida).

## Contrato

As rotas, corpos e erros estão na [referência REST](../v1.0/API-REFERENCE.md).
Os schemas HTTP representam apenas exportações de documento; a organização
inteira e o lote de NFS-e usam mutations do console.

Os endpoints JSON exigem API key e `X-Environment`. O download usa somente
o ticket no cabeçalho `X-Download-Token`, sem token na URL. O ticket mantém o
vínculo com a chave ou membro original, revalidado antes e depois de carregar
o arquivo. Respostas usam `Cache-Control: no-store`. Não se entrega URL de
storage. Um cursor do manifesto vale só para a exportação que o emitiu; outro
retorna `INVALID_CURSOR`, e a listagem recomeça sem cursor.

Repetir a chave de idempotência com a mesma seleção retorna a exportação
original, inclusive quando terminal. Seleção diferente retorna conflito.
Para outra tentativa após falha ou expiração, use uma nova chave.

## Console

O console gera a chave de idempotência e só troca por uma nova depois que o
servidor confirma o pedido anterior: uma falha de transporte preserva a chave,
e a nova tentativa devolve o pedido já aceito. Depois do pedido, a página
Exportações acompanha o estado pela assinatura da lista; o detalhe do
documento e o lote de NFS-e da competência leem só a exportação pedida, pelo
id (`exports.get`, com as regras da lista). Na página Exportações, uma nova
tentativa depois de uma resposta perdida, com mais de uma página de
exportações pedidas no meio, devolve um pedido que a tela só mostra depois de
"Carregar mais". A lista (`exports.list`) acrescenta `description` ao resumo,
lida depois de `exportAllowed`; o REST não muda. Quando a organização tem
Produção, o diálogo de exportar a organização escolhe o ambiente, e cada
exportação da lista diz o dela.

## Formato e consistência

Cada parte é JSON Lines comprimido com gzip. Os registros discriminados por
`type` são `manifest`, `document`, `version`, `item`, `artifact`,
`unclassified-artifact`, `original` e `part-end`. Referências documentais
usam os mesmos IDs públicos dos contratos de consulta. `original.content`
contém os bytes em base64 e `original.sha256` permite verificá-los. O hash da
parte cobre os bytes comprimidos. O console o confere antes de salvar.

As versões usam a projeção pública da consulta de documentos, com decimais exatos. Eventos são
versões com `payload.kind` específico. Informação fora da projeção pública
permanece nos originais. O pacote nunca contém IDs de storage, PFX, senhas,
chaves, envelopes, hashes de API keys ou tokens de sessão.

A seleção usa o instante da solicitação como limite superior de publicação
das versões e importação dos artefatos. Metadados documentais e situação
fiscal são observados durante a geração, com `observedAt`; o manifesto declara
essa consistência. Não é um snapshot transacional de todas as tabelas. Durante
ingestão ou reprocessamento concorrente, solicite outra exportação depois da
conclusão para obter o resultado final. A exportação da organização inclui
também originais ainda sem classificação, sem fabricar uma identidade fiscal.

As partes são sequenciais; o manifesto paginado lista o conjunto completo e
o último `part-end` tem `final: true`. Baixe todas as partes. Uma parte isolada
não representa a organização inteira. Nenhuma parte pode ser baixada antes
de toda a operação terminar com sucesso.

## Estados, limites e retenção

`running` termina em `succeeded`, `failed`, `revoked` ou `expired`. Os lotes
rodam no Workpool, com retentativa. Um cursor persistido e uma sequência de
commit impedem partes duplicadas. No pacote de documentos, falta de original
ou divergência de hash falha a operação inteira, sem pacote parcial anunciado
como completo. O usuário pode revogar a exportação em andamento.

Exportações em andamento, admissões e tickets têm limites técnicos por
organização e solicitante, independentes do plano. O teto de exportações em
andamento é um estado, não uma taxa: a recusa é `EXPORTS_RUNNING`, que a REST
publica como `RATE_LIMITED`, sem trocar o código de quem já o trata, com mensagem
própria e sem `Retry-After`, porque ninguém sabe quando uma delas termina
(#1146). Cada lote, cada original e
a exportação inteira têm teto de tamanho, e exceder falha explicitamente. Os
valores ficam no código de `platform/convex/exports*.ts`.

Novos jobs usam o checkpoint `keyset-v1`: uma query agrupa várias etapas
sequenciais, incluindo fases vazias, e revalida o acesso antes de começar. O
paginador por chave de `convex-helpers` permite percorrer os índices de mais
de uma fase na mesma query; os cursores nunca são executados em paralelo. Jobs
anteriores, sem esse marcador, continuam pelo paginador nativo de uma etapa
por query até terminar, preservando os cursores já persistidos. O lote para
pelas métricas da transação (bytes serializados, bytes lidos e registros
lidos), com possível acréscimo da última etapa indivisível.

Cada query devolve no máximo um original, sempre depois dos registros que o
precedem. O worker verifica tamanho e SHA-256 antes de avançar o checkpoint.
Somente o commit publica a parte e persiste o próximo checkpoint, com nova
verificação de autorização, prazo e sequência. Uma resposta perdida de leitura,
storage ou commit não autoriza pular dados nem publicar duas partes da mesma
sequência. Revogação entre queries é observada na próxima leitura; revogação
durante a geração impede o commit e o download.

Arquivos vencem 24 horas após a solicitação. A autorização verifica o prazo
mesmo antes da limpeza. Tarefas agendadas removem partes e, depois, os
metadados. Revogação e falha antecipam a remoção das partes e são estados
finais: o prazo só leva a `expired` a exportação em andamento ou pronta (#1263). Tickets são
curtos e têm limpeza própria. A auditoria segue a retenção operacional
existente, com referências e resultado, sem conteúdo. O scanner de storage
reconhece o MIME privado da exportação e apaga blobs órfãos de actions
interrompidas; não apaga partes vinculadas.

## Lote de XMLs das NFS-e por competência

Para o fechamento contábil (#746), o console exporta os XMLs das NFS-e que uma
empresa emitiu num ambiente, por competência. É uma exportação como as demais
(`documentExports`, Workpool, partes, tickets, revogação, prazo e limites
técnicos), com `selection: { kind: "nfse-competence", companyId, competence }`,
pedida em Emissões NFS-e por `exports.create`. A API REST não a oferece: só
exporta documento, e uma chave nunca é dona deste lote.

**Acesso.** Quem lê as emissões da empresa no console pede o lote: papel
`owner`, `admin`, `operator` ou `viewer`, com acesso à empresa
(`issuanceAccess` de leitura), num ambiente que o deployment serve à emissão da
empresa (`production` no site só depois da liberação da emissão,
[ADR 0013](../adr/0013-emissao-fiscal-no-site.md)). `developer` e quem não tem
acesso à empresa são recusados no pedido. O job guarda a associação, a versão
dela e a versão do acesso à empresa; `exportAllowed` as confere de novo em
cada leitura, na publicação, na lista, nas partes, no ticket e em cada
download, como nas outras exportações. Retirar o acesso antes da geração
recusa cada etapa, sem publicar arquivo; entre a leitura e a publicação, o
commit falha o lote com `ACCESS_REVOKED` e apaga o arquivo; depois, o ticket e
o download respondem `NOT_FOUND`. A leitura percorre só o índice da
organização, da empresa e do ambiente do job.

**Seleção.** A competência é o mês `AAAA-MM` congelado no snapshot da DPS, a
data fiscal da nota, e não depende do fuso do navegador. Uma nota da
competência entra mesmo se foi emitida ou paga em outro mês. Como a
competência nunca é posterior à data de emissão, nem esta ao pedido (E0015), a
leitura percorre as emissões pedidas desde o primeiro dia da competência, à
meia-noite de Brasília, até o instante do pedido da exportação, e filtra pela
competência do snapshot. Uma emissão pedida depois do pedido da exportação
fica de fora; a situação de cada nota é a observada durante a geração.

**Arquivos.** Cada etapa do worker grava até dois arquivos com a mesma
sequência (`exportParts.format`):

- `zip`: o XML de cada nota autorizada ou cancelada, com o evento de
  cancelamento, lido do armazenamento e conferido pelo tamanho e pelo SHA-256
  registrados, sem reconstrução: os bytes do ZIP são os preservados. Notas em
  processamento e rejeitadas não têm XML no lote. Um lote grande sai em mais de
  um ZIP, cada um completo por si.
- `csv`: um trecho do relatório de conferência, com decimal de vírgula, sem
  passar por ponto flutuante. A célula de texto que começa por `=`, `+`, `-`,
  `@`, tab ou retorno de carro sai com apóstrofo na frente, para a planilha não
  a executar como fórmula; decimais, inclusive negativos, saem intactos. O
  console baixa poucos trechos por vez, confere cada SHA-256 e os junta na ordem
  ([Download no console](#download-no-console));
  cada trecho gasta um ticket, e o relatório com mais trechos que o limite de
  tickets por minuto espera a próxima janela e continua de onde parou (#1108). O
  último trecho fecha com o resumo:
  quantidades e somas exatas por situação e moeda e o veredito do lote.

O relatório vai para fora do Painel, em geral ao contador, e por isso se explica
sozinho (#1514). A nota cuja operação parou sai como em Emissões ("Pausada",
"Falhou · sem desfecho"), separada das que estão com o fisco: ela não anda sem uma
pessoa. O cancelamento parado fica na observação da nota, que segue autorizada,
e no resumo. No sandbox, o nome dos arquivos, a coluna `ambiente` e o
resumo dizem que o conteúdo não tem validade fiscal; em produção os nomes não
mudam. Coluna nova entra no fim, porque há quem leia o CSV por posição.
`data_emissao_dps` é a data declarada na DPS, não a da NFS-e
([datas da nota](ISSUANCE.md#issuanceinput)).

Um XML ausente, grande demais ou com tamanho ou hash divergente não falha o
lote: o arquivo fica fora do ZIP e o relatório marca a nota; o outro arquivo
da mesma nota, se íntegro, entra. O lote é **completo** quando nenhuma nota
nem cancelamento está sem desfecho do fisco, parado ou não, e todo XML esperado
está no ZIP; senão, o resumo e o console o dão como incompleto. A última publicação
grava o resumo em `documentExports.conference`, que o console mostra na lista,
sem baixar arquivo. Nenhum arquivo traz ID interno, storage, certificado ou
chave.

## Download no console

Um arquivo só aparece para a pessoa depois de todas as partes conferidas; falha,
cancelamento ou saída da tela não deixam arquivo parcial. Um arquivo grande, no
navegador que tem `showSaveFilePicker` (Chromium), pede o destino antes e vai
direto ao disco: o navegador escreve num temporário e só o troca pelo definitivo
no fim. Firefox e Safari não têm o seletor e continuam juntando o arquivo na
memória. O arquivo pequeno também fica na memória, para não abrir um diálogo à
toa (`apps/console/src/exports/download-parts.ts`, #1024).

## Validação

`platform/convex/exports.test.ts` e `platform/convex/exportNfse.test.ts`
cobrem os dois formatos, inclusive acesso negado, isolamento e originais
ausentes ou corrompidos. `platform/convex/exports.benchmark.test.ts` compara o
worker completo com paginação nativa e em lotes sobre a mesma massa e exige
igualdade de todos os hashes das partes. `node scripts/proofs/prove-export-batches.mjs`,
com o worktree `platform` em execução, repete a medição no Convex nativo local
com dados sintéticos e grava o resultado em `.ci-results/125/native.json`.
`scripts/backup/prove-restore.mjs` exercita importação, exportação e download HTTP no
Convex nativo local antes de produzir o snapshot do ensaio.
