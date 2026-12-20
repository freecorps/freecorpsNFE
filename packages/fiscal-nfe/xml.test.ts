import { describe, expect, it } from "vite-plus/test";
import { parseNfeModel } from "./src/index";
import { unsignedNfe } from "./tests/danfeFixtures";

describe("NFe", () => {
  const root = "NFe";
  const xml = unsignedNfe();
  const withSignature = (body: string) =>
    xml.replace(
      `</${root}>`,
      `<!--fim--><Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><Object>${body}</Object></Signature></${root}>`,
    );
  it("identifica namespace estrangeiro sob a assinatura sem marcar a própria assinatura", () => {
    const fields = (body: string) =>
      parseNfeModel(Buffer.from(withSignature(body)), "synthetic").metadata.unsupportedFields;
    expect(fields("")).not.toContain("foreign-namespace");
    expect(fields('<extra xmlns="urn:teste"/>')).toContain("foreign-namespace");
  });
  it("confere o ID da raiz contra o último atributo de um elemento de outro namespace", () => {
    const modified = withSignature('<x:extra xmlns:x="urn:teste" x:iD="repetido"/>').replace(
      `<${root} `,
      `<${root} Id="repetido" `,
    );
    expect(() => parseNfeModel(Buffer.from(modified), "synthetic")).toThrow("XML_DUPLICATE_ID");
  });
});
