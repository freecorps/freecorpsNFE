# Como revisar o freecorpsNFE

- **Idioma.** Escreva os achados em português do Brasil, como o resto do
  projeto. Código, caminhos e identificadores ficam como estão.
- **Fontes.** As regras do projeto estão no `AGENTS.md`. As skills de revisão
  estão em `.agents/skills/`: `code-review`, `fiscal-review`, `convex-reviewer`
  e `convex-authz`. Quando o código diverge de um ADR em `docs/adr/`, o achado
  é a divergência; não proponha reescrever o ADR para justificar o código.
- **Sem comandos.** Este repositório é público e a revisão não roda comandos.
  Onde uma skill pede para executar uma prova, leia o código e o teste e diga
  qual teste provaria o achado, ou qual teste falta.
- **Achado concreto.** Cada achado traz `caminho:linha`, o cenário que o
  dispara (entrada, estado, ordem dos eventos) e o efeito. Não relate
  preferência de estilo como defeito; o lint e o formatador já cuidam disso.
- **Cubra as entradas.** Uma correção vale para console, REST, SDK, filas e
  execução agendada, e para cada modelo de documento (NF-e 55 importada, NFS-e
  emitida, NFS-e ABRASF só leitura). Confira o caso negado no servidor:
  esconder um botão não protege nada.
- **Armadilhas conhecidas.** Confira o diff contra
  [armadilhas.md](armadilhas.md).
