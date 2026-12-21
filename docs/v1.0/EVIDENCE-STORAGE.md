# Armazenamento das evidências

Esta política define onde cada evidência nova fica guardada, por quanto tempo
e como se confere. Ela complementa as regras de registro do
[índice de evidências](EVIDENCE.md) e não muda nenhum recibo existente. Desde
03/11/2026 o repositório é desenvolvido em público (decisão 6 do
[registro de 26–29/10](EVIDENCE.md#decisões-do-mantenedor-de-2629102026)): todo recibo versionado é público, e o que não pode
ser segue a [evidência restrita](#evidência-restrita).

O inventário de 20/10/2026, a linha de base (`storage-baseline.json`) e os
recibos anteriores à publicação ficaram no repositório arquivado,
`freecorps/freecorpsNFE-arquivo` (decisão 6); a cópia pública não traz nenhum
deles. O Git guarda para sempre o que entrou, enquanto os artefatos do GitHub
Actions expiram (`retention-days` dos workflows) e por isso nunca são a única
prova.

## Classes e destino

| Classe             | Exemplos                                                                                                                                        | Destino                                                                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Recibo exigido     | Gates de `deploy/platform-release.json` (`84/publico/legacy-reset.json` e outros), arquivos de `tests/coverage-matrix.json`, entradas de testes | Git, sempre. Caminho e bytes estáveis; mudança exige novo recibo e novo hash no consumidor.                                                                                                                  |
| Recibo e resumo    | `README.md`, JSON de resultado, `.txt` de comando, `.tsv`, roteiro `.mjs` da captura, manifesto de hashes                                       | Git. Precisa conter a conclusão: o que foi observado, onde e com qual conteúdo.                                                                                                                              |
| Dado bruto         | `.jsonl` de carga, saídas longas de ferramentas                                                                                                 | Git até o orçamento, se um teste ou a conclusão dependem dele; acima, resumo no Git e original na custódia.                                                                                                  |
| Mídia ilustrativa  | Capturas antes/depois, vídeo de jornada                                                                                                         | Anexo da PR, fora do Git. Entra no Git, dentro do orçamento, só a mídia de que um recibo exigido ou um teste depende, ou a prova de um aceite humano, de produção ou fiscal.                                 |
| Evidência restrita | Dados privados, IDs de ambiente privado, material que não pode ser público                                                                      | Nunca no Git, nem cifrada. Cifrada para os custodiantes, só na custódia, fora o recibo dos workflows de operação, com a conclusão e os hashes no recibo público ([evidência restrita](#evidência-restrita)). |

A conclusão de uma prova visual fica no texto, não na imagem: axe,
`horizontalOverflow`, contraste e rotas conferidas vão no JSON ou no README.
Uma captura mostra o resultado ao revisor; ela não é a única prova.

## Orçamento no Git

Para evidências novas, a partir desta política:

- Nenhum arquivo acima de **512 KiB**.
- No máximo **2 MiB de mídia** (`.png`, `.jpg`, `.gif`, `.webp`, `.webm`,
  `.mp4`, `.mov`) por diretório.
- PNG otimizado sem perda (por exemplo, `oxipng -o 4 --strip safe`) antes do
  commit. Vídeo só quando a sequência não cabe em capturas.

No arquivo, `scripts/evidence-storage.test.ts` recusava arquivos e
diretórios fora do orçamento e conferia que os 29 arquivos inventariados
continuavam com os mesmos bytes. Ele só confere recibos e não veio para a
cópia pública; aqui, o orçamento é conferido na revisão. Os diretórios do
inventário podem manter o tamanho atual, mas não crescer.

Captura de revisão vai anexada à PR. `scripts/repo/evidence-media.test.ts`
reprova mídia no diretório de evidência fora de `evidence/media-allowlist.txt`;
uma exceção que cabe no orçamento entra com uma linha nova na lista,
decidida pelo mantenedor no PR.

Exemplo: a revisão de uma tela nova em quatro variações (desktop/mobile,
claro/escuro) anexa as capturas à PR e escreve a conclusão no texto. Quando
um recibo versionado precisa citar a matriz, como
`console-design-telas-fiscais` (116 capturas, 19,4 MiB), versione o README,
os JSON de resultado, o roteiro de captura e um `media.sha256` com o hash de
todas as capturas; o conjunto vai anexado à PR.

## Fora do Git

O manifesto `media.sha256` usa o formato de `sha256sum` (hash, dois espaços,
nome do arquivo) e fica no diretório da evidência. Ele permite conferir
qualquer cópia do conjunto completo, mas não promete que essa cópia exista.

Anexos de PR e artefatos de CI servem à revisão e não têm retenção
garantida. Quando a mídia acima do orçamento precisa sobreviver, por ser a
prova de um aceite humano, de produção ou fiscal, ela vai à custódia privada:

- **Proposta:** um bucket R2 privado na conta Cloudflare da Freecorps, com
  bucket lock sem expiração no prefixo das evidências, no mesmo modelo do
  [backup externo](../operacao/backup.md). Ainda não existe; seu provisionamento é uma
  decisão do mantenedor.
- **Registro no Git:** chave do objeto, SHA-256 e tamanho do arquivo enviado
  (um `.tar` do conjunto, por exemplo), `media.sha256` do conteúdo,
  custodiante e procedimento de acesso.
- **Retenção:** no mínimo enquanto existir o recibo no Git que a referencia.
  Exclusão exige decisão registrada do mantenedor.
- **Conferência:** baixar o objeto, comparar o SHA-256 do arquivo e, depois
  de extraído, `sha256sum -c media.sha256`.

Até o bucket existir, mídia acima do orçamento não tem guarda durável. Se uma
prova depender dela, a exceção é decidida pelo mantenedor no PR e entra em
[`media-allowlist.txt`](evidence/media-allowlist.txt), visível no diff.

## Evidência restrita

Evidência restrita é o que prova um resultado mas não pode ser público:
recibo de workflow de produção com empresa ou CNPJ, resposta bruta do fisco,
saída de uma leitura de produção, captura de tela com dado de cliente. O
recibo versionado traz a conclusão e só identificadores sanitizados
(contagens, NSU, hashes e sufixos). O original sai cifrado:

1. Cifrar o original com `age`, um `-r` por destinatário de `recipients`
   em [`deploy/offsite-backup.json`](../../deploy/offsite-backup.json).
   Os custodiantes são as pessoas listadas ali.
2. Registrar no recibo público o SHA-256 do original e do arquivo cifrado, o
   tamanho e a chave do objeto na custódia.
3. Guardar o arquivo cifrado somente na custódia de evidências descrita em
   [Fora do Git](#fora-do-git). O Git não recebe nem o arquivo cifrado,
   porque é permanente e público. O artefato de CI não é custódia: ele
   expira, e qualquer pessoa o baixa; a única exceção vem logo abaixo.
4. Para conferir, um custodiante baixa e decifra o arquivo e compara o
   SHA-256 do original com o do recibo.

A exceção é o recibo dos workflows de operação (`capture-fiscal` e
`nfse-fiscal`), decidida pelo mantenedor em 03/11/2026. O
`receipt.full.json.age` vai cifrado no artefato do run para o operador ler
no prazo de retenção, de 30 dias, por `scripts/lib/sealed-receipt.mjs`.
O artefato serve à operação e não é custódia: uma prova que dependa desse
recibo leva o arquivo cifrado à custódia.

Até o bucket de evidências existir, a evidência restrita não tem guarda
durável. Se uma prova depender dela, a guarda é decidida pelo mantenedor no
PR.

## Custódia

O autor da entrega gera, sanitiza e versiona os recibos e o manifesto. O
revisor confere que a conclusão está no texto e que o orçamento foi
respeitado. O mantenedor, que assumiu a operação em 06/10/2026, custodia
o repositório e, quando existir, o bucket de evidências; aprova exceções ao
orçamento, envios e exclusões.

## Mídia já removida da árvore

As capturas e vídeos de revisão tirados da árvore continuam no histórico
público, que é a guarda deles: o README de cada diretório aponta o commit que
ainda os contém, e `media.sha256` confere qualquer cópia. Tirar da árvore
reduz o checkout, não o histórico; quem precisa de um clone menor pode usar
`git clone --filter=blob:limit=512k` e baixar os blobs sob demanda.
