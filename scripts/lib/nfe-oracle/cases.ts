import { readFileSync } from "node:fs";
import { SignedXml } from "xml-crypto";
import { accessKeyDigit } from "../../../packages/fiscal-core/src/accessKey";
import { corpus, corpusRoot, fixture } from "../../../tests/helpers/nfe-corpus";

/**
 * Entradas do oráculo (#923): todo caso do corpus de `tests/fixtures/nfe/4.00` e os casos
 * gerados aqui, a partir das mesmas notas sintéticas. A geração é determinística (RSA-SHA1
 * PKCS#1 v1.5 com a chave sintética do corpus), e `expectations.json` fixa o SHA-256 de cada
 * entrada: uma geração que muda os bytes reprova antes de qualquer comparação.
 */
export type OracleCase = { id: string; origin: "corpus" | "generated"; bytes: Buffer };

const ds = "http://www.w3.org/2000/09/xmldsig#",
  c14n = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315",
  ns = "http://www.portalfiscal.inf.br/nfe";
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const pem = (name: string) => readFileSync(new URL(name, corpusRoot), "utf8");

const authorized = () => fixture("invoice-authorized").toString("utf8");
/** O `NFe` de `invoice-authorized` sem a assinatura: o ponto de partida de cada variação. */
const unsignedNfe = () =>
  authorized()
    .match(/<NFe [\s\S]*<\/NFe>/)![0]
    .replace(/<Signature[\s\S]*<\/Signature>/, "");

const cents = (value: number) =>
  `${Math.floor(value / 100)}.${String(value % 100).padStart(2, "0")}`;

/** `items` cópias do item, com vProd, vNF e vPag somados (2 × 12,3456789012 = 24,69 por item). */
function withItems(nfe: string, items: number) {
  const item = nfe.match(/<det nItem="1">[\s\S]*?<\/det>/)![0];
  const [head, tail] = nfe.replace(item, "\u0000").split("<total>") as [string, string];
  const copies = Array.from({ length: items }, (_, i) =>
    item.replace('nItem="1"', `nItem="${i + 1}"`),
  ).join("");
  return head.replace("\u0000", copies) + "<total>" + tail.replaceAll("24.69", cents(2469 * items));
}

/** Assina o `infNFe` e devolve o `nfeProc` com o `digVal` do protocolo coerente. */
function signedProc(nfe: string, { status = "100" }: { status?: string } = {}) {
  const signer = new SignedXml({
    privateKey: pem("synthetic-signing-key.pem"),
    publicCert: pem("synthetic-certificate.pem"),
    signatureAlgorithm: ds + "rsa-sha1",
    canonicalizationAlgorithm: c14n,
  });
  signer.addReference({
    xpath: "//*[local-name()='infNFe']",
    transforms: [ds + "enveloped-signature", c14n],
    digestAlgorithm: ds + "sha1",
  });
  signer.computeSignature(nfe, {
    location: { reference: "//*[local-name()='NFe']", action: "append" },
  });
  const signed = signer.getSignedXml();
  const digest = /<DigestValue>([^<]+)<\/DigestValue>/.exec(signed)![1]!;
  return authorized()
    .replace(/<NFe [\s\S]*<\/NFe>/, () => signed)
    .replace(/<digVal>[^<]+<\/digVal>/, `<digVal>${digest}</digVal>`)
    .replace("<cStat>100</cStat>", `<cStat>${status}</cStat>`);
}

const text = (xml: string) => Buffer.from(xml, "utf8");
const key = "35260911222333000181550010000000691123456787";

/**
 * A nota assinada de `items` itens com outro número e, portanto, outra chave: notas distintas do
 * mesmo emitente, para as cargas de `bench:import` (#924).
 */
export function signedNote(number: number, items: number): Buffer {
  const base = `${key.slice(0, 25)}${String(number).padStart(9, "0")}${key.slice(34, 43)}`;
  const own = base + accessKeyDigit(base);
  const nfe = withItems(unsignedNfe(), items)
    .replaceAll(key, own)
    .replace("<nNF>69</nNF>", `<nNF>${number}</nNF>`)
    .replace(`<cDV>${key.at(-1)}</cDV>`, `<cDV>${own.at(-1)}</cDV>`);
  return text(signedProc(nfe).replaceAll(key, own));
}

/** Casos gerados: tamanho até o limite, rejeição, BOM, texto misto, namespaces e IDs. */
const generated: ReadonlyArray<readonly [string, () => Buffer]> = [
  // Notas assinadas e autorizadas, com totais coerentes; 990 é o máximo de `det` do leiaute.
  ...[1, 20, 100, 500, 990].map(
    (n) => [`signed-items-${n}`, () => text(signedProc(withItems(unsignedNfe(), n)))] as const,
  ),
  // Um item além do limite do leiaute e de `LIMITS.items`.
  ["signed-items-991", () => text(signedProc(withItems(unsignedNfe(), 991)))],
  // Protocolo de denegação (302) sobre uma nota íntegra de 20 itens.
  ["denied-items-20", () => text(signedProc(withItems(unsignedNfe(), 20), { status: "302" }))],
  ["bom-items-20", () => Buffer.concat([BOM, text(signedProc(withItems(unsignedNfe(), 20)))])],
  ["bom-event-110111", () => Buffer.concat([BOM, fixture("event-110111")])],
  // Acentos, referência de caractere, entidade e CDATA no texto, assinados depois.
  [
    "mixed-text-escapes",
    () =>
      text(
        signedProc(
          unsignedNfe()
            .replace("<natOp>VENDA SINTETICA</natOp>", "<natOp>VENDA SINT&#201;TICA</natOp>")
            .replace(
              "<xProd>PRODUTO SINTETICO</xProd>",
              "<xProd>PRODUTO AÇÃO &amp; <![CDATA[CIA <LTDA>]]></xProd>",
            ),
        ),
      ),
  ],
  // Texto solto entre elementos do `prod`: conteúdo misto que o leiaute não admite.
  [
    "mixed-content-stray-text",
    () => text(signedProc(unsignedNfe().replace("<prod><cProd>", "<prod>texto solto<cProd>"))),
  ],
  // Quebras de linha e recuo entre todos os elementos do `infNFe`, assinados depois.
  ["whitespace-indented", () => text(signedProc(unsignedNfe().replace(/></g, ">\n  <")))],
  // Quebra de linha fora da parte assinada do processo de evento.
  [
    "whitespace-event-110111",
    () => text(fixture("event-110111").toString("utf8").replace("</evento><", "</evento>\n<")),
  ],
  // O mesmo namespace redeclarado num filho e um prefixo a mais, sem uso, assinados depois.
  [
    "namespace-redeclared",
    () =>
      text(
        signedProc(
          unsignedNfe()
            .replace(`<NFe xmlns="${ns}">`, `<NFe xmlns="${ns}" xmlns:x="urn:synthetic:extra">`)
            .replace('<det nItem="1">', `<det xmlns="${ns}" nItem="1">`),
        ),
      ),
  ],
  // O Id do `infNFe` repetido no `infProt` do processo.
  [
    "duplicate-id-protocol",
    () => text(signedProc(unsignedNfe()).replace("<infProt>", `<infProt Id="NFe${key}">`)),
  ],
];

/** Todos os casos, na ordem do manifesto e depois dos gerados. */
export function oracleCases(): OracleCase[] {
  return [
    ...corpus.cases.map(({ id }) => ({ id, origin: "corpus" as const, bytes: fixture(id) })),
    ...generated.map(([id, build]) => ({ id, origin: "generated" as const, bytes: build() })),
  ];
}

/** Fonte e instante iguais para referência e candidato em todo caso. */
export const ORACLE_OPTIONS = {
  source: "imported-xml",
  evaluatedAt: corpus.evaluatedAt,
} as const;
