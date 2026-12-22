import { describe, expect, it } from "vite-plus/test";
import { certificateStatus } from "./company-status";
import { grantBlocker } from "../projects/project-grants";

const metadata = {
  cnpj: "00000000000191",
  subject: "CN=Certificado sintético",
  notAfter: Date.UTC(2027, 0, 15, 12),
  notBefore: Date.UTC(2026, 0, 15, 12),
  fingerprint: "ab",
};
type Cert = Parameters<typeof certificateStatus>[0][number];
const cert = (version: number, state: Cert["state"], withMeta = false): Cert =>
  ({ version, state, metadata: withMeta ? metadata : null }) as Cert;

describe("resumo do certificado na página da empresa", () => {
  it("não afirma ausência enquanto há páginas não carregadas", () => {
    expect(certificateStatus([cert(9, "rejected")], "CanLoadMore")).toEqual({
      text: "Nenhum ativo entre os envios recentes",
      tone: "warning",
    });
  });
});

describe("motivo do botão Salvar concessão", () => {
  const ready = {
    projectActive: true,
    companyId: "c1",
    existingLoaded: true,
    scopes: 1,
    environments: 1,
  };
  it("libera o envio quando tudo está preenchido", () => {
    expect(grantBlocker(ready)).toBe("");
  });
  it("explica cada bloqueio na ordem em que a pessoa resolve", () => {
    expect(grantBlocker({ ...ready, projectActive: false, companyId: "" })).toMatch(/Reative/);
    const choosing = { ...ready, companyId: "", existingLoaded: false };
    expect(grantBlocker({ ...choosing, companiesLoading: true })).toMatch(/Carregando/);
    expect(grantBlocker({ ...choosing, noCompany: true })).toMatch(/Nenhuma empresa/);
    // Choosing the company is up to the field, which the submit points at (#1028).
    expect(grantBlocker(choosing)).toBe("");
    expect(grantBlocker({ ...ready, existingLoaded: false })).toMatch(/Conferindo/);
    expect(grantBlocker({ ...ready, savedValuesMissing: true })).toMatch(/Carregue mais/);
    expect(grantBlocker({ ...ready, scopes: 0 })).toBe("Marque pelo menos um escopo.");
    expect(grantBlocker({ ...ready, environments: 0 })).toBe("Marque pelo menos um ambiente.");
  });
});
