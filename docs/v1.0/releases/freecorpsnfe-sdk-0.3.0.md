O [SDK TypeScript 0.3.0](https://www.npmjs.com/package/@freecorps/freecorpsnfe-sdk/v/0.3.0) saiu no npm em 12/12/2026 com o contrato 9.0.0 da API (#659).

```sh
npm install @freecorps/freecorpsnfe-sdk@0.3.0
```

## O que muda

A versão 0.3.0 volta a ler documentos, JSON, versões e itens de NF-e que a
0.2.0 recusava. O cliente descarta campos desconhecidos nas respostas.
Quando recebe um valor desconhecido em uma enumeração, ainda retorna
`INVALID_RESPONSE` e indica o caminho do campo em `detail`.

## Compatibilidade

A API já usa o contrato 10.0.0. A 0.3.0 pode recusar respostas com modelos
ou eventos mais recentes, mesmo com HTTP 200. Consulte os
[limites de compatibilidade](https://github.com/freecorps/freecorpsNFE/blob/main/packages/sdk/README.md)
antes de integrar.

## Pacote publicado

- Licença MIT
- Commit `6a20eaa30ac15e7a770654c8a50daeacff28fde1`
- SHA-256 do pacote `4e5ea6a7b44d061d9d77d58a0d05732d0d8292b4ec9ba0644f08c3167ceb3ea7`
- [Aceite e recibo da publicação](https://github.com/freecorps/freecorpsNFE/tree/main/docs/v1.0/evidence/659/2026-12-12)
