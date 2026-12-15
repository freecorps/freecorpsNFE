import { describe, expect, it } from "vite-plus/test";
import { parseCteModel } from "./src/cte";
import { parseNfeModel } from "./src/index";
import { cte } from "./tests/cteFixtures";
import { unsignedNfe } from "./tests/danfeFixtures";

describe.each([
  { root: "NFe", xml: unsignedNfe(), parse: parseNfeModel },
  { root: "CTe", xml: cte(), parse: parseCteModel },
])("$root", ({ root, xml, parse }) => {
  const withSignature = (body: string) =>
    xml.replace(
      `</${root}>`,
      `<!--fim--><Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><Object>${body}</Object></Signature></${root}>`,
    );
  it("identifica namespace estrangeiro sob a assinatura sem marcar a própria assinatura", () => {
    const fields = (body: string) =>
      parse(Buffer.from(withSignature(body)), "synthetic").metadata.unsupportedFields;
    expect(fields("")).not.toContain("foreign-namespace");
    expect(fields('<extra xmlns="urn:teste"/>')).toContain("foreign-namespace");
  });
  it("confere o ID da raiz contra o último atributo de um elemento de outro namespace", () => {
    const modified = withSignature('<x:extra xmlns:x="urn:teste" x:iD="repetido"/>').replace(
      `<${root} `,
      `<${root} Id="repetido" `,
    );
    expect(() => parse(Buffer.from(modified), "synthetic")).toThrow("XML_DUPLICATE_ID");
  });
});
