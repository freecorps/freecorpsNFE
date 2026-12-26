# SDK Freecorps

Use o SDK TypeScript da API v1 da Freecorps para emitir NFS-e, importar XML de
NF-e, consultar documentos e verificar webhooks em Node.js.

```sh
npm install @freecorps/freecorpsnfe-sdk
```

```ts
import { FreecorpsClient } from "@freecorps/freecorpsnfe-sdk";
const client = new FreecorpsClient({
  baseUrl: process.env.FREECORPS_BASE_URL!,
  apiKey: process.env.FREECORPS_API_KEY!,
  environment: "sandbox",
});
const documents = await client.documents.list({ companyId, limit: 20 });
const document = await client.documents.get(documentId, { companyId });
```

O exemplo pede `documents:read` na chave e na concessão da empresa, os mesmos
escopos da primeira chamada. Listar empresas (`client.companies.list`) pede
também `companies:read`.

No serviço hospedado, `baseUrl` é `https://api.nfe.freecorps.com.br`, sem `/v1`.

A 0.4.0 embute o contrato 10.0.0, o que a API responde. A 0.3.0, do contrato
9.0.0, não lê as respostas que trazem valor que ela não conhece: os documentos das NF-e e
NFS-e emitidas e das NFS-e capturadas, os destinos e entregas de webhook com
eventos `nfe_issuance.*`, os códigos de erro novos e, com uma chave de sandbox que tenha
`nfe:issue` ou `nfe:cancel`, `client.capabilities.get`. A 0.2.0, do contrato 8.0.0, não lê
capacidades, documentos, JSON, versões nem itens de NF-e. Nos dois casos o erro
é `INVALID_RESPONSE`, mesmo com HTTP 200: atualize o SDK.

Desde a 0.3.0, o SDK descarta das respostas os campos que não conhece, e um
campo novo da API não quebra mais a leitura. Valor novo num enum (modelo,
evento, estado) ainda falha com `INVALID_RESPONSE`, e o `detail` do erro diz
o caminho do campo recusado. Desde a 0.4.0, `client.capabilities.get` lê
modelos e eventos que o SDK ainda não conhece: ignore os que o seu sistema não
trata.

Requer Node 22 ou mais recente, com Fetch, AbortSignal e Web Crypto; os testes
rodam em Node 22 e 24. O receptor SQLite de referência usa `node:sqlite` e
requer Node 22.13 ou mais recente. O subpath `@freecorps/freecorpsnfe-sdk/webhooks` usa
somente Web Crypto; não importa Zod, Convex, React ou bibliotecas de login.
Outros runtimes não são declarados como testados.

Cada recurso da API é uma propriedade do cliente (`companies`, `documents`,
`imports`, `issuances`, `webhooks`...), com um método por operação. Os
parâmetros de path vêm primeiro, na ordem da rota; query e body vêm juntos num
objeto só, omitido quando a operação não tem nenhum dos dois; por último vêm as
opções `{ idempotencyKey, signal }`:

```ts
await client.imports.reserve({ companyId, files }, { idempotencyKey: "lote-42" });
await client.webhooks.rotateSecret(endpointId, { expectedVersion: 3, overlapMs: 3_600_000 });
const xml = await client.documents.downloadOriginal(artifactId, { companyId });
```

Esses métodos são gerados do contrato e chamam `call`, a forma de baixo nível,
que recebe o nome da operação da referência OpenAPI e `path`, `query` e `body`
separados: `client.call("listCompanies", { path: {}, query: { limit: 20 }, body: {} })`.
As duas formas têm a mesma validação, as mesmas retentativas e o mesmo prazo.
O timeout padrão de 30 segundos cobre todas as tentativas. `timeoutMs` aceita
inteiros de 1 a 2.147.483.647 ms e `maxRetries`, de 0 a 5; valores fora dessas
faixas são recusados antes de qualquer chamada. São no máximo dois
retries por padrão, apenas em leituras JSON e operações classificadas como idempotentes. Escritas
idempotentes exigem `idempotencyKey`, preservada byte a byte nas tentativas. A partir da 0.4.0,
`webhooks.createEndpoint` também é repetido quando você passa `idempotencyKey`; sem ela, faz uma
tentativa só, porque repetir cadastraria outro destino.
429/502/503/504 e falha de transporte permitem retry; Retry-After é respeitado
inclusive se o gateway não retornar JSON. A partir da 0.4.0, a espera que não cabe
no prazo falha na hora com a recusa recebida, como `RATE_LIMITED` com
`retryAfterMs`, em vez de virar `TIMEOUT`, e `detail` diz que a nova tentativa não foi
enviada. O mesmo vale quando a espera volta atrasada, com o prazo vencido. Um 429 sem
`Retry-After`, de um limite por ação ou de duas exportações em andamento, falha na primeira tentativa. Um erro JSON com
`retryable=false` impede retry automático. O erro exposto só anuncia `retryable`
quando a operação permite repetição segura. Upload, confirmação, controles de operação, edição,
exclusão e rotação de webhook não têm retry automático. Os downloads binários fazem uma tentativa.
A partir da 0.4.0, eles recusam com `INVALID_RESPONSE` o 200 de outro `Content-Type`, como a página
HTML de um proxy, e o erro de gateway sem JSON traz `retryable` pelo status. Inspecione o recurso após timeout.

A partir da 0.4.0, `stripeIssuanceKey` monta a chave da primeira
emissão usada pela conexão Stripe do mesmo projeto, empresa e ambiente.
Use o ID do objeto que dispara a emissão. Para faturas de assinatura, use
o ID da fatura. Para Checkout avulso sem fatura, use o ID da sessão.
Se o Checkout avulso gerar fatura, confira a modalidade da conexão.
Em **Só Checkout avulso**, use o ID da sessão mesmo com fatura. Em
**Todas as faturas** ou **Faturas e Checkout avulso**, use o ID da fatura.
**Só assinaturas** ignora a compra avulsa. A função não consulta a conexão.

```ts
import { stripeIssuanceKey } from "@freecorps/freecorpsnfe-sdk";
await client.issuances.create(pedido, { idempotencyKey: stripeIssuanceKey(fatura.id) });
```

Use desde a primeira tentativa. Trocar a chave de um pedido já enviado pode
duplicar a nota. Se os dados divergirem, confira o pedido original antes
de prosseguir. Mantenha um único emissor por cobrança.

A partir da 0.4.0, o cliente tem quatro fluxos prontos,
feitos das mesmas chamadas:

```ts
for await (const document of client.paginate("listDocuments", {
  path: {},
  query: { companyId },
  body: {},
}))
  console.log(document.id);
const operation = await client.waitForOperation(operationId);
const { batch } = await client.importXml(
  { companyId, files: [{ name: "nota.xml", bytes }] },
  { idempotencyKey: "pedido-42" },
);
for await (const { part, bytes } of client.downloadExport(exportId)) save(part.sequence, bytes);
```

`paginate` segue o cursor de qualquer lista paginada, nos três formatos de
página do contrato. `waitForOperation` consulta a operação a partir de 1 s,
dobrando até 10 s, dentro do limite de 60 chamadas por minuto da chave,
respeita o `Retry-After` e falha com `WAIT_TIMEOUT` depois de 5 minutos.
`importXml` reserva, envia, confirma e espera; repetido com a mesma
`idempotencyKey`, retoma a mesma importação sem segundo envio nem segunda
operação. Na espera, acompanha até duas operações em paralelo com um prazo
comum e devolve os resultados na ordem dos arquivos. O envio e a confirmação
continuam sequenciais. `downloadExport` baixa cada parte de uma exportação pronta com o
próprio ticket e confere o SHA-256. `FreecorpsError.retryAfterMs` traz o
`Retry-After` da recusa.

A partir da 0.4.0, o pedido recusado antes do envio traz `INVALID_REQUEST` com a
causa em `reason` e o campo em `field`, sem repetir o valor. A chave de
idempotência ausente ou malformada também: o código `IDEMPOTENCY_KEY_REQUIRED` da
0.3.0 virou `reason`.

O verificador recebe bytes originais, headers em minúsculas, segredo(s), `now`
e `toleranceMs` opcional. A tolerância padrão é de cinco minutos. A expiração
`validUntil` de cada segredo é conferida contra o timestamp e o relógio atual.
Falha criptográfica é diferente de evento duplicado ou versão antiga; o receptor
deve persistir esses controles junto do efeito de negócio.

Guia: https://nfe.freecorps.com.br/docs/sdk. Webhooks:
https://nfe.freecorps.com.br/docs/webhooks. Exemplo:
https://nfe.freecorps.com.br/developer/quickstart.ts. Não coloque API keys em código,
URLs ou bundles de navegador. O cliente e os contratos externos incorporados usam MIT. Consulte
[LICENSING.md](LICENSING.md).
