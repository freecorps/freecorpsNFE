# Aceite de @freecorps/freecorpsnfe-sdk 0.2.0 (#149)

A 0.2.0 do SDK traz os métodos por recurso gerados do contrato (#149, PR
#324). Ela foi preparada privada depois da 0.1.0 publicada em 03/11/2026
(`docs/v1.0/evidence/73/2026-11-03`). Esta mudança põe a 0.2.0 no registro de
aceite de `scripts/lib/distribution.mjs`, e o tarball dela passa a sair
público, com `publishConfig: { "access": "public" }` e sem `private`, como a
0.1.0. O contrato embutido continua o 8.0.0.

## Lote

O lote tem só o SDK: `fiscal-core`, `fiscal-nfe` e `fiscal-nfse` continuam na
0.1.0 de 01/11/2026, e `contracts` continua privado.

| Pacote                        | Versão | SHA-256 do tarball                                                 |
| ----------------------------- | ------ | ------------------------------------------------------------------ |
| `@freecorps/freecorpsnfe-sdk` | 0.2.0  | `c64ea3910e629f6592d56d8eeb942abefe2c16e9c9f1271fec2b7b7157cfc2bb` |

- `accepted.json`: o lote passado a `scripts/distribution/publish-packages.mjs`.
  O `codeSha` fica a definir até o merge desta PR: o script recusa publicar
  se ele não for o SHA da prova, e a prova vale para o checkout de onde o
  mantenedor publica.
- O hash não depende da revisão. O tarball tem 15 arquivos, todos com a data
  fixa de 26/10/1985 e o cabeçalho gzip sem data; nenhum arquivo cita SHA,
  data ou caminho do checkout. Duas provas em revisões diferentes desta
  branch, com Node v22.23.4 e Bun 1.4.0, deram o mesmo hash, igual ao do
  tarball de `bun run sdk:build`. Os bytes mudam só com as fontes do pacote,
  o lockfile ou a versão do Bun.
- Relação de `rights`: gerada por
  `node scripts/licenses/rights-relation.mjs <saída>` numa revisão desta
  branch, depois de `distribution:prove`. A saída, com os quatro pacotes
  públicos, tinha SHA-256
  `b639cde58808d0c92cc0ab569c953de17cbe9789e784badd6ce6575f450d81d5`; a
  entrada do SDK relaciona os 15 arquivos do tarball. Ela grava o `codeSha` da
  prova, então o hash muda no merge mesmo com os mesmos bytes: gerada em duas
  revisões desta branch, ela só diferiu nesse campo. O mantenedor a gera de
  novo no SHA do merge. Ela não é versionada aqui porque identifica os
  autores pelo login, e a cópia pública cita o mantenedor pelo papel.

A prova é `bun run distribution:prove`, num checkout limpo, depois de
`bun run packages:build`, `bun run contracts:build` e `bun run sdk:build`,
com Node v22.23.4 e Bun 1.4.0.

## Aceite

Pendente. O mantenedor aceita na #149, no SHA do merge desta PR, `rights` e
`release-acceptance` deste pacote, versão e hash.

## Recibo

Pendente da publicação. A PR do recibo grava aqui o `codeSha`, a data, a
integridade no registry e a instalação pelo registry, e registra a versão
publicada com o comando abaixo. A mesma PR atualiza `README.md`, a seção
"Chamar a API pelo SDK" de `docs/v1.0/SDK.md` e `apps/docs/content/docs/sdk.mdx`,
que dizem "0.2.0, ainda não publicada": `tests/publicSite.test.ts` exige esse
aviso enquanto `packages/sdk/published.json` não registra a 0.2.0.

```sh
bun run sdk:compat --record .ci-results/83/freecorps-freecorpsnfe-sdk-0.2.0.tgz --accepted docs/v1.0/evidence/149/2026-12-08/accepted.json --published-at <data ISO>
```

`bun scripts/distribution/prove-distribution.mjs --registry` não serve para
este lote, como no da #73: ele compara os quatro pacotes públicos com os
reconstruídos da revisão, e os tarballs de `fiscal-core`, `fiscal-nfe` e
`fiscal-nfse` refeitos em 08/12/2026 diferem dos publicados em 01/11/2026. A
prova recusa `fiscal-core` antes de chegar ao SDK. A conferência pelo registry
segue a da #73: a integridade de `npm view` e um consumidor limpo com
`scripts/lib/sdk-distribution-consumer.mjs`.
