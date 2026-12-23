import { describe, expect, it } from "vite-plus/test";
import { normalizeCnpj } from "../fiscal-core/src/cnpj";
import { validCpf } from "../fiscal-core/src/cpf";
import { validateAccessKey } from "../fiscal-core/src/accessKey";
import { routes, transferPaths, uploadResponse } from "./src/external";
import {
  exampleValues,
  operationDocs,
  transferDocs,
  type TransferOperationId,
} from "./src/operationDocs";

const routeNames = Object.keys(routes) as (keyof typeof routes)[];
const transferIds = Object.values(transferPaths).flatMap((methods) =>
  Object.values(methods).map((operation) => operation.operationId as TransferOperationId),
);
const sorted = (values: readonly string[]) => [...values].sort((a, b) => a.localeCompare(b));

describe("exemplos das operações (#661)", () => {
  it("documenta exatamente as operações do contrato", () => {
    expect(sorted(Object.keys(operationDocs))).toEqual(sorted(routeNames));
    expect(sorted(Object.keys(transferDocs))).toEqual(sorted(transferIds));
    expect(routeNames.length + transferIds.length).toBe(73);
  });

  it("cada exemplo de rota é aceito pelo validator do pedido e da resposta", () => {
    // Uma lista só: a falha de qualquer rota aparece com o nome dela, sem um caso por rota.
    const refused = routeNames.flatMap((name) => {
      const { example } = operationDocs[name];
      const failures: string[] = [];
      if (!routes[name].input.safeParse(example.request).success) failures.push(`${name}: pedido`);
      if (!routes[name].output.safeParse(example.response).success)
        failures.push(`${name}: resposta`);
      return failures;
    });
    expect(refused).toEqual([]);
  });

  it("transferências: parâmetros do exemplo cobrem os obrigatórios e a resposta JSON confere", () => {
    for (const methods of Object.values(transferPaths))
      for (const operation of Object.values(methods)) {
        const { example } = transferDocs[operation.operationId as TransferOperationId];
        for (const parameter of operation.parameters)
          if (parameter.required) {
            const value = example.parameters[parameter.name];
            expect(value, parameter.name).toBeTruthy();
            const schema: { minLength?: number; maxLength?: number; enum?: readonly string[] } =
              parameter.schema;
            if (schema.minLength) expect(value!.length).toBeGreaterThanOrEqual(schema.minLength);
            if (schema.maxLength) expect(value!.length).toBeLessThanOrEqual(schema.maxLength);
            if (schema.enum) expect(schema.enum).toContain(value);
          }
      }
    expect(() => uploadResponse.parse(transferDocs.uploadImport.example.response)).not.toThrow();
  });

  it("usa só identificações fictícias com dígito verificador válido", () => {
    expect(normalizeCnpj(exampleValues.issuerCnpj)).toBe(exampleValues.issuerCnpj);
    expect(normalizeCnpj(exampleValues.recipientCnpj)).toBe(exampleValues.recipientCnpj);
    expect(validCpf(exampleValues.takerCpf)).toBe(true);
    expect(validateAccessKey(exampleValues.accessKey).ok).toBe(true);
    // National NFS-e key: 49 positions and a modulo 11 check digit, weights 2..9 from the right.
    const nfse = exampleValues.nfseAccessKey;
    let total = 0;
    for (let i = 48, weight = 2; i >= 0; i--, weight = weight === 9 ? 2 : weight + 1)
      total += Number(nfse[i]) * weight;
    expect(nfse[49]).toBe(String(total % 11 < 2 ? 0 : 11 - (total % 11)));
    const text = JSON.stringify({ operationDocs, transferDocs });
    // Every CNPJ, CPF or access key the examples carry is one of the fictitious values above.
    const known = new Set<string>([
      exampleValues.issuerCnpj,
      exampleValues.recipientCnpj,
      exampleValues.takerCpf,
      exampleValues.accessKey,
      exampleValues.nfseAccessKey,
    ]);
    const identities = text.match(
      /(?<![0-9])(?:[0-9]{11}|[0-9]{14}|[0-9]{44}|[0-9]{50})(?![0-9])/g,
    );
    expect(identities?.filter((value) => !known.has(value)) ?? []).toEqual([]);
  });
});
