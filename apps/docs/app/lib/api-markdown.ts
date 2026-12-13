// /docs/api/<operação>.md: one operation of the contract in Markdown, for
// agents, written from the same per-operation document the HTML page renders
// (openapi.server.ts), so neither is a copy of the other (#715). Build time
// only; the guides' Markdown is markdown.server.ts.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Schema = { [key: string]: Json };
type Parameter = {
  name: string;
  in: string;
  required?: boolean;
  description?: string;
  schema?: Schema;
  example?: Json;
};
type Media = { schema?: Schema; example?: Json };
type Header = { description?: string; schema?: Schema };
type Response = {
  description?: string;
  headers?: Record<string, Header>;
  content?: Record<string, Media>;
};
export type OperationInput = {
  title: string;
  operationId: string;
  method: string;
  path: string;
  server: string;
  operation: {
    description?: string;
    parameters?: Parameter[];
    requestBody?: { required?: boolean; description?: string; content: Record<string, Media> };
    responses: Record<string, Response>;
    security?: Record<string, string[]>[];
  };
  security?: Record<string, string[]>[];
  securitySchemes: Record<string, Schema>;
  schemas: Record<string, Schema>;
};

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
const table = (head: string[], rows: string[][]) =>
  [head, head.map(() => "---"), ...rows]
    .map((cells) => `| ${cells.map(cell).join(" | ")} |`)
    .join("\n");
const code = (value: string) => `\`${value}\``;
const json = (value: Json | undefined) => JSON.stringify(value);
const refName = (ref: string) => ref.replace("#/components/schemas/", "");
/**
 * The anchor a Markdown renderer gives a heading, as GitHub does: lower case,
 * punctuation dropped except `-` and `_`, spaces as `-`.
 */
export const headingAnchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M} _-]/gu, "")
    .replaceAll(" ", "-");

const text = (value: Json | undefined, fallback: string) =>
  typeof value === "string" ? value : fallback;
const isObject = (value: Json | undefined): value is Schema =>
  !!value && typeof value === "object" && !Array.isArray(value);
const ownVariants = (schema: Schema) =>
  (
    (Array.isArray(schema.oneOf)
      ? schema.oneOf
      : Array.isArray(schema.anyOf)
        ? schema.anyOf
        : []) as Json[]
  ).filter(isObject);
// A union of unions is one list, so the type column and the rows of the fields
// count the same variants (`data.payload`: 7 objects, variante 1 to 7).
const variantsOf = (schema: Schema): Schema[] =>
  ownVariants(schema).flatMap((variant) =>
    ownVariants(variant).length && !isObject(variant.properties) && variant.type === undefined
      ? variantsOf(variant)
      : [variant],
  );
const hasFields = (schema: Schema): boolean =>
  isObject(schema.properties) ||
  variantsOf(schema).some(hasFields) ||
  (isObject(schema.items) && hasFields(schema.items));

/** The type of a schema in one line: `string`, `array<Error>`, `string | null`. */
export function typeOf(schema: Schema): string {
  if (typeof schema.$ref === "string") {
    const name = refName(schema.$ref);
    return `[${name}](#${headingAnchor(name)})`;
  }
  const variants = variantsOf(schema);
  if (variants.length) return variants.map(typeOf).join(" | ");
  const types = Array.isArray(schema.type) ? schema.type.map(String) : [text(schema.type, "")];
  return types
    .map((type) =>
      type === "array" && isObject(schema.items) ? `array<${typeOf(schema.items)}>` : type || "any",
    )
    .join(" | ");
}

/** Values and limits of a schema, as a sentence for the description column. */
function constraints(schema: Schema): string {
  const out: string[] = [];
  if (schema.const !== undefined) out.push(`Sempre ${code(json(schema.const))}.`);
  if (Array.isArray(schema.enum))
    out.push(`Um de: ${schema.enum.map((value) => code(json(value))).join(", ")}.`);
  if (typeof schema.format === "string") out.push(`Formato ${code(schema.format)}.`);
  if (typeof schema.pattern === "string") out.push(`Expressão regular ${code(schema.pattern)}.`);
  const limits: [string, string][] = [
    ["minLength", "Mínimo de caracteres"],
    ["maxLength", "Máximo de caracteres"],
    ["minimum", "Mínimo"],
    ["maximum", "Máximo"],
    ["minItems", "Mínimo de itens"],
    ["maxItems", "Máximo de itens"],
  ];
  for (const [key, label] of limits)
    if (typeof schema[key] === "number") out.push(`${label}: ${schema[key]}.`);
  if (schema.default !== undefined) out.push(`Valor padrão: ${code(json(schema.default))}.`);
  return out.join(" ");
}

// The limits of a union of scalars live in its variants (`string | null`
// with an enum, three patterns of access key): one variant speaks for the
// union, several are told apart by number, as in the type column.
function variantConstraints(schema: Schema): string {
  const variants = variantsOf(schema)
    .map((variant, index) => ({ index, text: hasFields(variant) ? "" : constraints(variant) }))
    .filter((variant) => variant.text);
  if (variants.length === 1) return variants[0]!.text;
  return variants.map((variant) => `Variante ${variant.index + 1}: ${variant.text}`).join(" ");
}

const describe = (schema: Schema) =>
  [
    typeof schema.description === "string" ? schema.description : "",
    constraints(schema),
    variantConstraints(schema),
  ]
    .filter(Boolean)
    .join(" ");

/**
 * The fields of a schema, nested ones by path (`taker.document`, `items[].id`).
 * A schema with variants lists each one under its number. References stop the
 * walk: their fields are in the schema's own section.
 */
export function fieldRows(schema: Schema, prefix = "", depth = 0): string[][] {
  if (depth > 8 || typeof schema.$ref === "string") return [];
  const rows: string[][] = [];
  if (isObject(schema.properties)) {
    const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
    for (const [name, value] of Object.entries(schema.properties)) {
      if (!isObject(value)) continue;
      const path = `${prefix}${name}`;
      rows.push([code(path), typeOf(value), required.has(name) ? "sim" : "não", describe(value)]);
      rows.push(...fieldRows(value, `${path}.`, depth + 1));
    }
  }
  if (isObject(schema.items)) {
    const items = schema.items;
    rows.push(...fieldRows(items, `${prefix ? prefix.slice(0, -1) : ""}[].`, depth + 1));
  }
  // Numbered by their place in the whole union, the one the type column shows.
  const variants = variantsOf(schema);
  const withFields = variants.filter(hasFields);
  if (variants.length > 1 && withFields.length > 1)
    variants.forEach((variant, index) => {
      if (hasFields(variant))
        rows.push(...fieldRows(variant, variantPrefix(prefix, index + 1), depth + 1));
    });
  else if (withFields.length === 1) rows.push(...fieldRows(withFields[0]!, prefix, depth + 1));
  return rows;
}

// `taker (variante 1).kind`; a body with variants starts at `(variante 1) kind`.
const variantPrefix = (prefix: string, n: number) =>
  prefix ? `${prefix.slice(0, -1)} (variante ${n}).` : `(variante ${n}) `;

const fieldTable = (schema: Schema) => {
  const rows = fieldRows(schema);
  return rows.length ? table(["Campo", "Tipo", "Obrigatório", "Descrição"], rows) : "";
};

function references(value: Json, schemas: Record<string, Schema>, found = new Set<string>()) {
  if (Array.isArray(value)) for (const item of value) references(item, schemas, found);
  else if (isObject(value))
    for (const [key, item] of Object.entries(value)) {
      if (key === "$ref" && typeof item === "string") {
        const name = refName(item);
        if (!found.has(name) && schemas[name]) {
          found.add(name);
          references(schemas[name], schemas, found);
        }
      } else references(item, schemas, found);
    }
  return found;
}

function authentication(input: OperationInput) {
  const requirements = input.operation.security ?? input.security ?? [];
  if (requirements.length === 0) return "Sem autenticação.";
  const ways = requirements.map((requirement) =>
    Object.keys(requirement)
      .map((key) => {
        const scheme = input.securitySchemes[key];
        if (scheme?.type === "http" && scheme.scheme === "bearer")
          return `cabeçalho ${code(`Authorization: Bearer <${text(scheme.bearerFormat, "token")}>`)}`;
        if (scheme?.type === "apiKey")
          return `cabeçalho ${code(`${text(scheme.name, "X-Token")}: <token>`)}`;
        return code(key);
      })
      .join(" e "),
  );
  return `Autenticação: ${ways.join(", ou ")}.`;
}

const exampleBlock = (example: Json | undefined) =>
  example === undefined
    ? ""
    : `Exemplo:\n\n\`\`\`json\n${JSON.stringify(example, null, 2)}\n\`\`\``;

export function operationMarkdown(input: OperationInput): string {
  const { operation } = input;
  const route = `${input.method.toUpperCase()} ${input.path}`;
  const out: string[] = [
    `# ${input.title}`,
    `${code(route)} · Operação ${code(input.operationId)} · Servidor ${code(input.server)}`,
  ];
  if (operation.description) out.push(operation.description);
  out.push(authentication(input));

  const parameters = operation.parameters ?? [];
  if (parameters.length)
    out.push(
      "## Parâmetros",
      table(
        ["Nome", "Em", "Tipo", "Obrigatório", "Descrição"],
        parameters.map((parameter) => {
          const schema = parameter.schema ?? {};
          const example =
            parameter.example === undefined ? "" : `Exemplo: ${code(json(parameter.example))}.`;
          return [
            code(parameter.name),
            parameter.in,
            typeOf(schema),
            parameter.required ? "sim" : "não",
            [parameter.description ?? "", describe(schema), example].filter(Boolean).join(" "),
          ];
        }),
      ),
    );

  const body = operation.requestBody;
  if (body) {
    out.push("## Corpo da requisição");
    if (body.description) out.push(body.description);
    for (const [mediaType, media] of Object.entries(body.content)) {
      const schema = media.schema ?? {};
      out.push(
        `${code(mediaType)}, ${body.required ? "obrigatório" : "opcional"}. Tipo: ${typeOf(schema)}.`,
        fieldTable(schema),
        exampleBlock(media.example),
      );
    }
  }

  out.push("## Respostas");
  for (const [status, response] of Object.entries(operation.responses)) {
    out.push(`### ${status === "default" ? "Demais status (`default`)" : status}`);
    if (response.description) out.push(response.description);
    const headers = Object.entries(response.headers ?? {});
    if (headers.length)
      out.push(
        table(
          ["Cabeçalho", "Tipo", "Descrição"],
          headers.map(([name, header]) => [
            code(name),
            typeOf(header.schema ?? {}),
            [header.description ?? "", describe(header.schema ?? {})].filter(Boolean).join(" "),
          ]),
        ),
      );
    const content = Object.entries(response.content ?? {});
    if (content.length === 0) out.push("Sem corpo.");
    for (const [mediaType, media] of content) {
      const schema = media.schema ?? {};
      out.push(
        `${code(mediaType)}. Tipo: ${typeOf(schema)}.`,
        fieldTable(schema),
        exampleBlock(media.example),
      );
    }
  }

  const named = [...references(operation as Json, input.schemas)].sort();
  if (named.length) {
    out.push("## Schemas");
    for (const name of named) {
      const schema = input.schemas[name]!;
      out.push(`### ${name}`);
      if (typeof schema.description === "string") out.push(schema.description);
      out.push(`Tipo: ${typeOf(schema)}.`, fieldTable(schema));
    }
  }
  return `${out.filter(Boolean).join("\n\n")}\n`;
}
