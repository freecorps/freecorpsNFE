# Aceite e publicação de @freecorps/freecorpsnfe-sdk 0.2.0 (#149)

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

- `accepted.json`: o lote passado a `scripts/distribution/publish-packages.mjs`,
  com o `codeSha` `1117f2cc99d3f9af21d9b6e4d2776626ab0fe768`, merge da PR
  #351, gravado depois da prova: o script recusa publicar se ele não for o
  SHA da prova.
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
  autores pelo login, e a cópia pública cita o mantenedor pelo papel. A
  relação do SHA do merge está em [Aceite](#aceite).

A prova é `bun run distribution:prove`, num checkout limpo, depois de
`bun run packages:build`, `bun run contracts:build` e `bun run sdk:build`,
com Node v22.23.4 e Bun 1.4.0.

## Aceite

O mantenedor aceitou na #149, em 08/12/2026, `rights` e `release-acceptance`
deste pacote, versão e hash, antes do merge desta PR
([registro](https://github.com/freecorps/freecorpsNFE/issues/149#issuecomment-7519225467)).
A publicação saiu de um checkout limpo do merge,
`1117f2cc99d3f9af21d9b6e4d2776626ab0fe768`, com Node v22.23.4 e Bun 1.4.0:
`distribution:prove` passou com `dirty: false` e o SHA-256 da tabela, e a
relação de `rights` regenerada nesse SHA, fora do repositório, tem SHA-256
`f4be916d4a9928d1d632fd318e4d1b40dbe3dbac12e96c0356384f60d566cf3e`.

## Publicar

Num checkout limpo do SHA do merge desta PR, com Node v22.23.4 e Bun 1.4.0:

1. `vp install --frozen-lockfile`, depois `bun run packages:build`,
   `bun run contracts:build`, `bun run sdk:build` e
   `bun run distribution:prove`. Confira que o SHA-256 do SDK em
   `.ci-results/83/tarballs.json` é o da tabela acima.
2. `node scripts/licenses/rights-relation.mjs <fora do repositório>/rights.json`.
3. Só depois da prova, troque o `codeSha` de `accepted.json` pelo SHA do
   merge. Editar antes deixa a prova com `dirty: true`, e o script recusa.
4. `npm login` na conta da organização `freecorps` e
   `node scripts/distribution/publish-packages.mjs docs/v1.0/evidence/149/2026-12-08/accepted.json --dry-run`.
5. Sem erro, o mesmo comando sem `--dry-run`. Com um token granular que só
   pode preparar publicações, o npm recusa com `E_STAGE_REQUIRED`; nesse
   caso, prepare o mesmo tarball conferido pela prova com
   `npx npm@11 stage publish .ci-results/83/freecorps-freecorpsnfe-sdk-0.2.0.tgz --access public --tag latest`
   e aprove a publicação preparada em npmjs.com com 2FA.

## Recibo

- O mantenedor seguiu os passos acima. `--dry-run` passou; a publicação pelo
  script foi recusada com `E_STAGE_REQUIRED`, porque o token granular da
  conta só pode preparar publicações. O mesmo tarball, com o SHA-256 da
  tabela, foi preparado com `npx npm@11 stage publish` (`--access public
  --tag latest`) e aprovado em npmjs.com com 2FA. O conteúdo publicado é o
  do tarball preparado, então os bytes continuam os aceitos.
- O registry registra a 0.2.0 em `2026-12-08T17:32:16.966Z`, com a tag
  `latest`.
- Integridade no registry:
  `sha512-3gjPmgrydp9IDS/mA/ufQlufla7NzHLiMHDWfqog0GOweGP2tkr90j3WiM2b94PNgdARUq7mGrziU3sfLp0EDg==`,
  shasum `cbe58f1d7fee3bdbdf31a8f231215b7a59af3e65`. O tarball baixado com
  `npm pack @freecorps/freecorpsnfe-sdk@0.2.0`, fora do repositório, tem o
  SHA-256 aceito,
  `c64ea3910e629f6592d56d8eeb942abefe2c16e9c9f1271fec2b7b7157cfc2bb`, e 15
  arquivos.
- `npm view @freecorps/freecorpsnfe-sdk@0.2.0`: licença MIT, dependência só
  `zod` 4.6.7.
- `packages/sdk/published.json` registra a 0.2.0, com a cópia das
  declarações em `packages/sdk/published/0.2.0/`, gravada por:

```sh
bun run sdk:compat --record freecorps-freecorpsnfe-sdk-0.2.0.tgz --accepted docs/v1.0/evidence/149/2026-12-08/accepted.json --published-at 2026-12-08T17:32:16.966Z
```

A cópia da 0.1.0 saiu na mesma mudança: o gate compara só com a última
versão publicada. `packages/contracts/published.json` não muda, porque a
0.2.0 embute o mesmo contrato 8.0.0.

## Instalação pelo registry

Num consumidor limpo, fora do repositório, `npm install
@freecorps/freecorpsnfe-sdk@0.2.0 @freecorps/fiscal-core@0.1.0` instalou três
pacotes: o SDK, com a integridade acima, `@freecorps/fiscal-core` 0.1.0 e
`zod` 4.6.7. `scripts/lib/sdk-distribution-consumer.mjs`, com os vetores de
`packages/contracts/fixtures/webhooks.json`, respondeu
`{"runtime":"v22.23.4","vectors":14,"exactDecimal":"passed"}`.

`bun scripts/distribution/prove-distribution.mjs --registry` não serve para
este lote, como no da #73: ele compara os quatro pacotes públicos com os
reconstruídos da revisão, e os tarballs de `fiscal-core`, `fiscal-nfe` e
`fiscal-nfse` refeitos em 08/12/2026 diferem dos publicados em 01/11/2026. A
prova recusa `fiscal-core` antes de chegar ao SDK. A conferência pelo registry
segue a da #73: a integridade de `npm view`, o hash do tarball baixado e o
consumidor limpo acima.
