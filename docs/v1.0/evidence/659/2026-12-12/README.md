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

- O mantenedor seguiu os passos acima no checkout limpo do merge
  `6a20eaa30ac15e7a770654c8a50daeacff28fde1`. `distribution:prove` passou com
  `dirty: false` e o SHA-256 da tabela; a relação de `rights` regenerada nesse
  SHA, fora do repositório, tem SHA-256
  `a70f8d9b076f79fa009bf97fd8c9f17d39e7c76078ec0f0bbf5687a68cbdd9eb`.
  `accepted.json` passou a ter esse `codeSha`, e o `--dry-run` passou.
- A primeira tentativa pelo script falhou com 404 no `PUT`, sem login: o
  `npm login` dentro do repositório é recusado com `EBADDEVENGINES`, porque o
  `package.json` da raiz declara o Bun em `devEngines`. Com o login feito fora
  do repositório, a 0.3.0 foi preparada e aprovada em npmjs.com com 2FA. O
  conteúdo publicado é o do tarball conferido pela prova.
- O registry registra a 0.3.0 em `2026-12-12T22:59:35.739Z`, com a tag
  `latest`.
- Integridade no registry:
  `sha512-aAcgkFDNdayGF92ujbnN5imlPzWuoM7Q6we4zklGQrymNfEcjouXnULjafp/TWfbH6v71X62ukoWQ68dYXbYUA==`,
  shasum `10cc370591227cdcc80968b5d6ba58d2b2429b32`, 16 arquivos. O tarball
  baixado com `npm pack @freecorps/freecorpsnfe-sdk@0.3.0`, fora do
  repositório, tem o SHA-256 aceito,
  `4e5ea6a7b44d061d9d77d58a0d05732d0d8292b4ec9ba0644f08c3167ceb3ea7`.
- `npm view @freecorps/freecorpsnfe-sdk@0.3.0`: licença MIT, dependência só
  `zod` 4.6.7.
- `packages/sdk/published.json` registra a 0.3.0, com a cópia das
  declarações em `packages/sdk/published/0.3.0/`, gravada por:

```sh
bun run sdk:compat --record freecorps-freecorpsnfe-sdk-0.3.0.tgz --accepted docs/v1.0/evidence/659/2026-12-12/accepted.json --published-at 2026-12-12T22:59:35.739Z
```

A cópia da 0.2.0 saiu na mesma mudança: o gate compara só com a última
versão publicada. `packages/contracts/published.json` passa a registrar o
contrato 9.0.0, com o commit do merge e o SHA-256 de `docs/v1.0/openapi.json`
nesse commit (`625e03d45bfdf860ab6e83d8f3650ee2061494d75e1b96b27d7f2c1f072a0294`);
desde então o gate recusa mudança incompatível no major 9.

## Instalação pelo registry

Num consumidor limpo, fora do repositório, `npm install
@freecorps/freecorpsnfe-sdk@0.3.0 @freecorps/fiscal-core@0.1.0` instalou três
pacotes: o SDK, com a integridade acima, `@freecorps/fiscal-core` 0.1.0 e
`zod` 4.6.7. `scripts/lib/sdk-distribution-consumer.mjs`, com os vetores de
`packages/contracts/fixtures/webhooks.json`, respondeu
`{"runtime":"v22.23.4","vectors":14,"exactDecimal":"passed"}`.

No mesmo consumidor, com um `fetch` sintético, `capabilities.get` leu uma
resposta com `apiVersion` `10.0.0` e campos novos na raiz e em `limits`,
descartando-os, e recusou um modelo desconhecido com
`INVALID_RESPONSE` e `detail`
`resposta fora do contrato do SDK em data.models.0 (invalid_value)`.

Como na #73 e na #149, `prove-distribution.mjs --registry` não serve para um
lote só do SDK: ele compara os quatro pacotes públicos com os reconstruídos,
e os de `fiscal-core`, `fiscal-nfe` e `fiscal-nfse` refeitos hoje diferem dos
publicados em 01/11/2026. A conferência pelo registry é a integridade, o hash
do tarball baixado e o consumidor limpo acima.

## O que ficou sem prova

O critério da #659 contra a API publicada (`quickstart.ts` e o receptor de
webhook numa pasta limpa, com uma chave sandbox) pede uma chave do serviço
hospedado, que não está neste ambiente. Os exemplos compilam contra os tipos
publicados (`scripts/contracts/examples-published-sdk.test.ts`).
