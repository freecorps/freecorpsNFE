import {
  routes,
  transferPaths,
  uploadResponse,
  apiVersion,
  errorResponse,
  toJsonSchema,
} from "../../packages/contracts/src/external.ts";
import {
  operationDocs,
  transferDocs,
  exampleValues,
  fieldDocs,
  fieldDocsByOperation,
  operationTags,
} from "../../packages/contracts/src/operationDocs.ts";
import {
  errorCodes,
  errorsByStatus,
  errorStatusText,
} from "../../packages/contracts/src/operationErrors.ts";

/**
 * Every operation publishes a summary, a description and an example (#661); one missing stops the
 * generation instead of reaching the OpenAPI without them.
 * @param {string} operationId
 * @param {any} doc
 */
function documented(operationId, doc) {
  if (!doc?.summary?.trim() || !doc.description?.trim() || !doc.example)
    throw new Error(`Operação sem resumo, descrição ou exemplo: ${operationId}`);
  return doc;
}
/**
 * The description of a parameter or body field (#661): the operation's own text, then the schema's
 * `.describe()`, then the shared text of the name. Without any, the generation stops.
 * @param {string} operationId
 * @param {string} name
 * @param {{ description?: string } | undefined} schema
 */
function fieldDescription(operationId, name, schema) {
  const text = fieldDocsByOperation[operationId]?.[name] ?? schema?.description ?? fieldDocs[name];
  if (!text?.trim()) throw new Error(`Parâmetro sem descrição: ${operationId} ${name}`);
  return text;
}
/** Each parameter with its description, placed after `in`. */
const describedParameters = (operationId, parameters) =>
  parameters.map(({ name, in: location, ...rest }) => ({
    name,
    in: location,
    description: fieldDescription(operationId, name, rest.schema),
    ...rest,
  }));
/** Top-level body fields gain the shared description of their name, when there is one. */
function describeBody(operationId, body) {
  for (const [name, schema] of Object.entries(body.properties ?? {})) {
    const text = fieldDocsByOperation[operationId]?.[name] ?? schema.description ?? fieldDocs[name];
    if (text) schema.description = text;
  }
}
/** The group of an operation (#661), by the first segment of its path after `/v1`; none leaves
 * the operation without `tags`, which `documentationGaps` reports. */
function tagged(path) {
  const segment = path.split("/")[2];
  const tag = operationTags.find(({ segments }) => segments.includes(segment ?? ""));
  return tag ? { tags: [tag.name] } : {};
}
const requestIdHeader = {
  schema: { type: "string" },
  description: "Referência de suporte, igual ao requestId do corpo.",
};
const retryAfterHeader = {
  schema: { type: "string" },
  description:
    "Segundos até a próxima tentativa, nos limites de requisições por chave, por organização e de tickets. A cota do plano e os limites de uma ação não o enviam.",
};
/**
 * One response per error status the operation can answer (#661), each a copy of `default` with
 * the codes of that status. The 429 adds `Retry-After`.
 * @param {string} operationId
 * @param {{ name: string, in: string }[]} fields parameters and body fields, as `errorCodes` reads them
 * @param {any} fallback the operation's `default` response
 */
function errorResponses(operationId, fields, fallback) {
  return Object.fromEntries(
    errorsByStatus(errorCodes(operationId, fields)).map(([status, codes]) => [
      String(status),
      {
        ...fallback,
        description: `${errorStatusText[status]} Códigos: ${codes.map((code) => `\`${code}\``).join(", ")}.`,
        ...(status === 429
          ? { headers: { ...fallback.headers, "Retry-After": retryAfterHeader } }
          : {}),
      },
    ]),
  );
}
const otherErrors =
  "Outro status de erro, como 405 `METHOD_NOT_ALLOWED` de um método que a API não encaminha; o corpo segue o mesmo schema `Error`.";
/** Example of the request header each operation needs, when the operation docs leave it out. */
const headerExample = (name, route, doc) =>
  name === "X-Environment"
    ? (doc.example.environment ?? "sandbox")
    : route.path.includes("webhook")
      ? exampleValues.webhookIdempotencyKey
      : exampleValues.idempotencyKey;

export function openApi() {
  /** @type {Record<string, object>} */
  const schemas = {};
  /** @type {Record<string, Record<string, object>>} */
  const paths = {};
  const json = (schema) => {
    const { $schema: _dialect, ...value } = toJsonSchema(schema, { target: "draft-2020-12" });
    return value;
  };
  const content = (name) => ({
    "application/json": { schema: { $ref: `#/components/schemas/${name}` } },
  });
  schemas.Error = json(errorResponse);
  schemas.UploadResponse = json(uploadResponse);
  for (const [path, methods] of Object.entries(transferPaths))
    paths[path] = Object.fromEntries(
      Object.entries(methods).map(([method, operation]) => {
        const id = operation.operationId;
        const doc = documented(id, transferDocs[id]);
        const { responses, parameters, ...rest } = operation;
        // Every answer of the transport carries `X-Request-Id` (`observedAction`), bytes included.
        /** @type {Record<string, any>} */
        const answered = Object.fromEntries(
          Object.entries(responses).map(([status, response]) => [
            status,
            {
              ...response,
              headers: { ...response.headers, "X-Request-Id": requestIdHeader },
              ...(status === "default" || doc.example.response === undefined
                ? {}
                : {
                    content: Object.fromEntries(
                      Object.entries(response.content).map(([type, media]) => [
                        type,
                        { ...media, example: doc.example.response },
                      ]),
                    ),
                  }),
            },
          ]),
        );
        const { default: fallback, ...success } = answered;
        return [
          method,
          {
            operationId: id,
            summary: doc.summary,
            description: doc.description,
            ...tagged(path),
            ...rest,
            parameters: describedParameters(id, parameters).map((parameter) => ({
              ...parameter,
              example: doc.example.parameters[parameter.name],
            })),
            responses: {
              ...success,
              ...errorResponses(id, parameters, fallback),
              default: { ...fallback, description: `${fallback.description}. ${otherErrors}` },
            },
          },
        ];
      }),
    );
  for (const [name, route] of Object.entries(routes)) {
    const doc = documented(name, operationDocs[name]);
    const input = json(route.input);
    schemas[`${name}Request`] = input;
    schemas[`${name}Response`] = json(route.output);
    const parameters = [
      {
        name: "X-Environment",
        in: "header",
        required: true,
        schema: { type: "string", enum: ["sandbox", "production"] },
      },
    ];
    for (const location of ["path", "query"]) {
      const group = input.properties[location];
      for (const [key, schema] of Object.entries(group.properties))
        parameters.push({
          name: key,
          in: location,
          required: group.required?.includes(key) ?? false,
          schema,
          ...(key in doc.example.request[location]
            ? { example: doc.example.request[location][key] }
            : {}),
        });
    }
    if (route.retry === "idempotent" || route.retry === "with-key")
      parameters.push({
        name: "Idempotency-Key",
        in: "header",
        required: route.retry === "idempotent",
        schema: { type: "string", pattern: route.idempotencyPattern },
      });
    const headers = {
      "X-Request-Id": requestIdHeader,
      "Cache-Control": { schema: { type: "string", const: "no-store" } },
    };
    const success =
      "location" in route
        ? {
            ...headers,
            Location: {
              schema: { type: "string" },
              description: `Recurso aceito, no formato ${route.location}.`,
            },
          }
        : headers;
    for (const parameter of parameters)
      if (parameter.in === "header") parameter.example = headerExample(parameter.name, route, doc);
    describeBody(name, input.properties.body);
    const fallback = { description: otherErrors, headers, content: content("Error") };
    (paths[route.path] ??= {})[route.method.toLowerCase()] = {
      operationId: name,
      summary: doc.summary,
      description: doc.description,
      ...tagged(route.path),
      parameters: describedParameters(name, parameters),
      "x-scope": route.scope,
      "x-retry-policy": route.retry,
      ...(route.method === "GET"
        ? {}
        : {
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: input.properties.body,
                  example: doc.example.request.body,
                },
              },
            },
          }),
      responses: {
        [route.status]: {
          description: "Sucesso",
          headers: success,
          content: {
            "application/json": {
              ...content(`${name}Response`)["application/json"],
              example: doc.example.response,
            },
          },
        },
        ...errorResponses(
          name,
          [
            ...parameters,
            ...Object.keys(input.properties.body.properties ?? {}).map((key) => ({
              name: key,
              in: "body",
            })),
          ],
          fallback,
        ),
        default: fallback,
      },
    };
  }
  const document = {
    openapi: "3.1.0",
    info: {
      title: "Freecorps API de documentos",
      version: apiVersion,
      description:
        "IDs públicos são strings opacas. Capabilities não concedem acesso nem seguem os escopos da chave: devolvem o ambiente da chave e os modelos e capacidades que ele atende para ao menos uma das suas empresas; na Produção do site, só o que as liberações dessas empresas atendem. Sandbox: importação de NF-e modelo 55 e emissão NFS-e com transporte simulado, sem validade fiscal. Produção no site, por empresa: com a captura de NF-e liberada, a NF-e modelo 55 capturada da distribuição DF-e, a consulta e a exportação desses documentos, webhooks e a conexão de captura; com a emissão real liberada, a emissão e o cancelamento de NFS-e na Sefin Nacional, com validade fiscal, a consulta e a exportação dessas notas e webhooks. Retirada uma liberação, a leitura e a exportação do que ela já trouxe continuam. A captura de NFS-e tem liberação própria e ainda não está disponível na Produção do site. Importação, emissão de NF-e, referências e CNPJ ficam no sandbox.",
    },
    // The hosted API; a self-hosted installation answers at its own address.
    servers: [{ url: "https://api.nfe.freecorps.com.br" }],
    security: [{ apiKey: [] }],
    tags: operationTags.map(({ name, description }) => ({ name, description })),
    paths,
    components: {
      securitySchemes: {
        apiKey: { type: "http", scheme: "bearer", bearerFormat: "API key" },
        uploadTicket: { type: "apiKey", in: "header", name: "X-Upload-Token" },
      },
      schemas,
    },
  };
  const gaps = documentationGaps(document);
  if (gaps.length) throw new Error(`Contrato sem documentação: ${gaps.join(", ")}`);
  return document;
}

/**
 * What a client generator needs and the document lacks (#661): an operation without a tag, a
 * parameter without description, an operation without an error status, or an operation
 * authenticated by API key without its 401 and 429.
 * @param {any} document
 */
export function documentationGaps(document) {
  const gaps = [];
  for (const methods of Object.values(document.paths))
    for (const operation of Object.values(methods)) {
      const id = operation.operationId;
      if (!operation.tags?.length) gaps.push(`${id}: sem tag`);
      for (const parameter of operation.parameters ?? [])
        if (!parameter.description?.trim()) gaps.push(`${id}: parâmetro ${parameter.name}`);
      const statuses = Object.keys(operation.responses ?? {});
      if (!statuses.some((status) => /^[45]\d\d$/.test(status)))
        gaps.push(`${id}: sem resposta de erro`);
      const security = operation.security ?? document.security ?? [];
      if (security.some((entry) => "apiKey" in entry))
        for (const status of ["401", "429"])
          if (!statuses.includes(status)) gaps.push(`${id}: sem ${status}`);
    }
  return gaps;
}

/** Annotation keywords of OpenAPI and JSON Schema: text and examples for people, never validated. */
const annotations = new Set(["summary", "description", "example", "examples", "tags"]);
/** Keywords whose value maps names to objects: the keys there are names, not keywords, so a
 * property called `description` stays compared. */
const namedMaps = new Set([
  "paths",
  "schemas",
  "securitySchemes",
  "responses",
  "headers",
  "content",
  "encoding",
  "links",
  "callbacks",
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
  "dependentRequired",
  "mapping",
  "scopes",
  "variables",
  "parameters",
]);
/** Keywords whose value is data, compared as it is. */
const dataValues = new Set(["enum", "const", "default"]);

/**
 * The document without its annotations (#661): what remains is what a client validates.
 * @param {unknown} value
 * @param {boolean} [named] whether `value` is a map of names (see `namedMaps`)
 * @returns {unknown}
 */
function withoutAnnotations(value, named = false) {
  if (Array.isArray(value)) return value.map((item) => withoutAnnotations(item));
  if (value === null || typeof value !== "object") return value;
  /** @type {Record<string, unknown>} */
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (named) result[key] = withoutAnnotations(item);
    else if (annotations.has(key)) continue;
    else if (dataValues.has(key)) result[key] = item;
    else result[key] = withoutAnnotations(item, namedMaps.has(key));
  }
  return result;
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** A new response header only documents what the server sends: a schema and nothing else. */
const documentationHeader = (header) =>
  header !== null &&
  typeof header === "object" &&
  Object.keys(header).length === 1 &&
  "schema" in header;

/**
 * A response stays compatible when everything but its headers is unchanged, every header it
 * declared stays the same and every new header is documentation.
 */
function responseKept(before, after) {
  if (!after) return false;
  const { headers: beforeHeaders = {}, ...beforeRest } = before;
  const { headers: afterHeaders = {}, ...afterRest } = after;
  return (
    same(beforeRest, afterRest) &&
    Object.entries(afterHeaders).every(([name, header]) =>
      name in beforeHeaders ? same(beforeHeaders[name], header) : documentationHeader(header),
    ) &&
    Object.keys(beforeHeaders).every((name) => name in afterHeaders)
  );
}

/**
 * An existing operation keeps everything but annotations. Its responses may gain an error status
 * (4xx or 5xx) that repeats what `default` already declared, plus documentation headers such as
 * `Retry-After` on the 429.
 */
function operationKept(before, after) {
  if (!after) return false;
  const { responses: beforeResponses = {}, ...beforeRest } = withoutAnnotations(before);
  const { responses: afterResponses = {}, ...afterRest } = withoutAnnotations(after);
  if (!same(beforeRest, afterRest)) return false;
  for (const [status, response] of Object.entries(beforeResponses))
    if (!responseKept(response, afterResponses[status])) return false;
  return Object.entries(afterResponses).every(
    ([status, response]) =>
      status in beforeResponses ||
      (/^[45]\d\d$/.test(status) &&
        "default" in beforeResponses &&
        responseKept(beforeResponses.default, response)),
  );
}

/** Conservative compatibility gate: every changed existing operation requires an explicit major version.
 * Annotations (`summary`, `description`, `example`, `examples`, `tags`), `servers` and `tags` at the
 * root, an error status that repeats `default` and a new response header are ignored, since they
 * change neither the bytes of a response nor what a client validates (maintainer decision of
 * 14/12/2026, #661). Any other change, additive ones included, is refused; this is deliberate and
 * documented. New operations are allowed. This never silently approves an unknown schema keyword. */
export function compatibilityFailures(previous, next) {
  const previousMajor = Number(previous.info.version.split(".")[0]);
  const nextMajor = Number(next.info.version.split(".")[0]);
  if (nextMajor < previousMajor) return ["root info.version: major downgrade"];
  if (nextMajor > previousMajor) return [];
  const failures = [];
  for (const field of ["openapi", "security"])
    if (!same(previous[field], next[field])) failures.push(`root ${field}`);
  for (const [name, scheme] of Object.entries(previous.components.securitySchemes ?? {}))
    if (
      !same(withoutAnnotations(scheme), withoutAnnotations(next.components.securitySchemes?.[name]))
    )
      failures.push(`securityScheme ${name}`);
  for (const [path, methods] of Object.entries(previous.paths))
    for (const [method, operation] of Object.entries(methods))
      if (!operationKept(operation, next.paths[path]?.[method]))
        failures.push(`${method.toUpperCase()} ${path}`);
  for (const [name, schema] of Object.entries(previous.components.schemas))
    if (!same(withoutAnnotations(schema), withoutAnnotations(next.components.schemas[name])))
      failures.push(`schema ${name}`);
  return failures;
}

const major = (document) => Number(document.info.version.split(".")[0]);

/**
 * Contract gate since the maintainer decision of 26/10/2026: a major that was never published
 * accepts changes. `published` is the last published OpenAPI (null while nothing was published);
 * `base` is the contract the change starts from (the PR base). Lowering the major is refused
 * against both. Inside the published major, every structural change to an existing operation or schema is
 * refused by `compatibilityFailures`, with or without a minor bump.
 */
export function contractGateFailures({ base, published, next }) {
  const failures = [];
  if (base && major(next) < major(base)) failures.push("root info.version: major downgrade");
  if (published) {
    if (major(next) < major(published))
      failures.push(`root info.version: major downgrade from published ${published.info.version}`);
    else if (major(next) === major(published))
      failures.push(...compatibilityFailures(published, next));
  }
  return failures;
}

/**
 * The last published contract, from the versioned record in packages/contracts/published.json.
 * `readAtCommit(commit)` returns the text of docs/v1.0/openapi.json at that commit; when the
 * record names a `snapshot` (a contract published before the public repository, whose commit
 * lives only in the archived one), `readSnapshot(path)` reads that versioned copy instead. Either
 * way its SHA-256 and version must match the record, so the baseline cannot drift from what was
 * published.
 * @param {any} record
 * @param {(commit: string) => string} readAtCommit
 * @param {(text: string) => string} sha256
 * @param {((path: string) => string) | null} [readSnapshot]
 */
export function publishedBaseline(record, readAtCommit, sha256, readSnapshot = null) {
  if (record.published === null) return null;
  const { version, commit, openapiSha256, snapshot } = record.published;
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Contrato publicado: commit inválido");
  if (
    snapshot !== undefined &&
    !/^packages\/contracts\/published\/[a-z0-9.-]+\.json$/.test(snapshot)
  )
    throw new Error("Contrato publicado: snapshot inválido");
  if (snapshot !== undefined && !readSnapshot)
    throw new Error("Contrato publicado: o registro pede o snapshot");
  const text = snapshot === undefined ? readAtCommit(commit) : readSnapshot(snapshot);
  if (sha256(text) !== openapiSha256)
    throw new Error(`Contrato publicado: SHA-256 de ${commit} difere do registro`);
  const document = JSON.parse(text);
  if (document.info.version !== version)
    throw new Error(`Contrato publicado: versão ${document.info.version} difere de ${version}`);
  return document;
}
