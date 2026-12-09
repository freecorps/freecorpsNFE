# Fragmentos do changelog

Cada PR que muda o que alguém usa acrescenta aqui um arquivo novo,
`<slug>.md` com o assunto (letras minúsculas, dígitos e hífen, como
`exportacao-ptax-da-fatura.md`; o número da issue sozinho colide entre duas PRs
da mesma issue), com uma ou mais entradas de lista no formato
da seção "Não publicado" do [CHANGELOG.md](../CHANGELOG.md):

```markdown
- O que mudou para quem usa, em pt-BR, com o número da issue (#443).
```

Um arquivo por PR, sem título. Duas PRs abertas ao mesmo tempo criam arquivos
diferentes e não conflitam, o que não acontece quando as duas editam o topo do
`CHANGELOG.md` (#443). Para corrigir uma entrada ainda aqui, edite o
fragmento; uma entrada já trazida para o `CHANGELOG.md` se corrige lá.

Na publicação, `bun run changelog:collect` traz os fragmentos para o topo de
"Não publicado", o mais novo primeiro, e os apaga
([release.md](../docs/operacao/release.md)). A coleta confere todos antes
de gravar e recusa fragmento com nome fora do padrão, com título ou que não
começa por uma entrada de lista. Nenhum teste lê esta pasta, e uma PR de código
com o seu fragmento continua no grafo reduzido do CI.
