# Aceite e publicação de @freecorps/freecorpsnfe-sdk 0.3.0 (#659)

A 0.3.0 do SDK embute o contrato 9.0.0, que a API no ar já responde, e lê
respostas com campos que ela não conhece (#659, PR #781). A 0.2.0 do npm, do
contrato 8.0.0, recusa com `INVALID_RESPONSE` a consulta de capacidades, o
documento, o JSON, as versões e os itens de NF-e. Esta mudança põe a 0.3.0 no
registro de aceite de `scripts/lib/distribution.mjs`, e o tarball dela passa
a sair público, com `publishConfig: { "access": "public" }` e sem `private`,
como a 0.2.0.

## Lote

O lote tem só o SDK: `fiscal-core`, `fiscal-nfe` e `fiscal-nfse` continuam na
0.1.0 de 01/11/2026, e `contracts` continua privado.

| Pacote                        | Versão | SHA-256 do tarball                                                 |
| ----------------------------- | ------ | ------------------------------------------------------------------ |
| `@freecorps/freecorpsnfe-sdk` | 0.3.0  | `4e5ea6a7b44d061d9d77d58a0d05732d0d8292b4ec9ba0644f08c3167ceb3ea7` |

- `accepted.json`: o lote passado a `scripts/distribution/publish-packages.mjs`.
  O `codeSha` fica a definir até o merge: o mantenedor grava o SHA do merge
  depois da prova, porque o script recusa publicar se ele não for o SHA da
  prova.
- O tarball tem 16 arquivos. Como na 0.2.0, o hash não depende da revisão:
  os bytes mudam só com as fontes do pacote, o lockfile ou a versão do Bun.
  Uma mudança no SDK ou no contrato antes do merge muda o hash, e a tabela
  precisa ser refeita.
- Relação de `rights`: gerada por
  `node scripts/licenses/rights-relation.mjs <saída>` fora do repositório,
  depois de `distribution:prove` num checkout limpo desta branch. Ela não é
  versionada aqui porque identifica os autores pelo login; grava o `codeSha`
  da prova, então o mantenedor a gera de novo no SHA do merge e registra o
  hash em [Aceite](#aceite). Gerada no checkout limpo de
  `8a82dde89c1a30d7324197d83db8f19c57ba830d`, onde `distribution:prove` passou
  com `dirty: false` e o SHA-256 da tabela, ela tem SHA-256
  `bd3c7070b9a521b073092c5094b71f4e10b4553c9f5541d8664ea3543a7d2ac7`.

A prova é `bun run distribution:prove`, num checkout limpo, depois de
`bun run packages:build`, `bun run contracts:build` e `bun run sdk:build`,
com Node v22.23.4 e Bun 1.4.0.

## Aceite

O mantenedor aceitou na #659, em 12/12/2026, `rights` e `release-acceptance`
deste pacote, versão e hash, antes do merge desta PR
([registro](https://github.com/freecorps/freecorpsNFE/issues/659#issuecomment-7661283792)).
A prova que ele cita é a do checkout limpo de
`8a82dde89c1a30d7324197d83db8f19c57ba830d`, com o hash da tabela e a relação
de `rights` acima. Se a prova do SHA do merge der outro hash, o aceite não
vale para ele.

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
   `node scripts/distribution/publish-packages.mjs docs/v1.0/evidence/659/2026-12-12/accepted.json --dry-run`.
5. Sem erro, o mesmo comando sem `--dry-run`. Com um token granular que só
   pode preparar publicações, o npm recusa com `E_STAGE_REQUIRED`; nesse
   caso, prepare o mesmo tarball conferido pela prova com
   `npx npm@11 stage publish .ci-results/83/freecorps-freecorpsnfe-sdk-0.3.0.tgz --access public --tag latest`
   e aprove a publicação preparada em npmjs.com com 2FA.

## Recibo

Pendente: entra numa PR depois da publicação, com a integridade no registry,
o hash do tarball baixado, `packages/sdk/published.json`, o registro do
contrato 9.0.0 em `packages/contracts/published.json` e o consumidor limpo
instalado do registry.
