`@freecorps/freecorpsnfe-sdk` 0.2.0, publicado no npm em 08/12/2026.

```bash
npm install @freecorps/freecorpsnfe-sdk@0.2.0
```

## O que muda

Cada recurso da API REST `/v1` vira uma propriedade do cliente, com um método
por operação, gerado do contrato (#149, #324):

```ts
// 0.1.0
await client.call("listCompanies", { path: {}, query: { limit: 20 }, body: {} });
// 0.2.0
await client.companies.list({ limit: 20 });
```

- Os parâmetros de path vêm por posição, query e body num objeto só e, por
  último, as opções `{ idempotencyKey, signal }` de `call`.
- Os downloads binários também ficam nos recursos:
  `client.documents.downloadOriginal`, `client.documents.downloadDanfe` e
  `client.issuances.downloadArtifact`.
- Os métodos por recurso têm a mesma validação, as mesmas retentativas e o
  mesmo prazo de `call`.

A mudança é aditiva: `call`, os downloads do cliente e o verificador de
webhook (`@freecorps/freecorpsnfe-sdk/webhooks`) continuam iguais. O contrato
embutido continua o 8.0.0; quem usa a 0.1.0 atualiza sem mudar código.

## Limites

- A API já está no contrato 9.0.0, que acrescentou à emissão NFS-e os campos
  `exchangeRule` e `invoiceDate`. A 0.2.0 embute o 8.0.0 e recusa com
  `INVALID_RESPONSE` toda emissão em moeda estrangeira, e a página da lista
  de emissões que traz uma delas. A emissão em reais e as demais rotas
  continuam legíveis. A 0.3.0, que embute o 9.0.0, ainda não foi publicada.
- Node 22 ou mais novo. Única dependência: `zod` 4.6.7.
- `@freecorps/fiscal-core`, `@freecorps/fiscal-nfe` e `@freecorps/fiscal-nfse`
  continuam na 0.1.0.

## Bytes publicados

| Campo                   | Valor                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| Commit dos bytes        | `1117f2cc99d3f9af21d9b6e4d2776626ab0fe768`                                                        |
| SHA-256 do tarball      | `c64ea3910e629f6592d56d8eeb942abefe2c16e9c9f1271fec2b7b7157cfc2bb`                                |
| Integridade no registry | `sha512-3gjPmgrydp9IDS/mA/ufQlufla7NzHLiMHDWfqog0GOweGP2tkr90j3WiM2b94PNgdARUq7mGrziU3sfLp0EDg==` |
| Licença                 | MIT                                                                                               |

Aceite e recibo da publicação:
[`docs/v1.0/evidence/149/2026-12-08`](https://github.com/freecorps/freecorpsNFE/tree/main/docs/v1.0/evidence/149/2026-12-08).
Guia do SDK: https://nfe.freecorps.com.br/docs/sdk
