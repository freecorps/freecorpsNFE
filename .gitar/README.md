# Configuração do Gitar

O [Gitar](https://docs.gitar.ai) revisa as PRs deste repositório pelo app
`gitar-bot`, em período de teste. Esta pasta diz a ele o que conta como risco,
quais verificações rodar e quais defeitos já apareceram aqui. A revisão do
Mira (`freecorps-review`) é outra, descrita em
[ci.md](../docs/desenvolvimento/ci.md#revisão-automática-mira).

Nada aqui é fonte de regra. O Gitar lê sozinho o `AGENTS.md`, o `CLAUDE.md` e
as skills de `.agents/skills/`, e os arquivos desta pasta apontam para eles em
vez de copiá-los. Uma regra nova do projeto entra no `AGENTS.md` ou na skill;
aqui entra só o que é próprio do Gitar.

| Caminho                  | Para que serve                                                 |
| ------------------------ | -------------------------------------------------------------- |
| `config/risk.md`         | Quais caminhos tornam a PR de risco alto, médio ou baixo       |
| `rules/*.md`             | Verificações que podem reprovar a PR                           |
| `review/como-revisar.md` | Como revisar sem rodar comandos, idioma e formato dos achados  |
| `review/armadilhas.md`   | Defeitos que já apareceram em PRs mergeadas, para não voltarem |

O repositório é público, e o Gitar não roda comandos em repositório público.
Por isso as regras pedem leitura do código e apontam o teste que provaria o
achado, sem executá-lo.

## Manter as armadilhas

Quando um bot ou uma pessoa encontrar numa PR um defeito real que pode voltar
em outro lugar, acrescente uma entrada em `review/armadilhas.md` com o número
da PR, o padrão e o que conferir. Defeito pontual, sem padrão, não entra.

## Remover

Se o Gitar não for mantido, apague esta pasta e a linha `".gitar/"` de
`scripts/public-copy/public-tree.mjs`, que classifica cada caminho versionado
para a árvore pública. Nenhum outro arquivo depende dela. As configurações
feitas no painel do Gitar ficam fora do repositório e se desfazem por lá.
