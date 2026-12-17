// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  discardDrafts,
  draftAllowlists,
  hasDraft,
  sanitize,
  useFormDraft,
  type DraftScope,
} from "./form-drafts";

const scope: DraftScope = {
  membershipId: "m1",
  membershipVersion: 1,
  organizationId: "org",
  companyId: "c1",
  accessVersion: "a1",
};
const address = {
  street: "Rua A",
  number: "1",
  complement: "",
  district: "Centro",
  city: "Campinas",
  state: "SP",
  postalCode: "13010000",
};
const company = (name: string) => ({ name, address: { ...address } });

afterEach(() => {
  cleanup();
  discardDrafts();
});

/** Mounts the company form's draft, types `name` and unmounts it, as a disconnect does. */
function typeAndLeave(name: string, where: DraftScope = scope) {
  const { result, unmount } = renderHook(() =>
    useFormDraft("company-registration", where, { version: 3, values: company("Oficina") }),
  );
  act(() => result.current.edit(company(name)));
  unmount();
}
const remount = (where: DraftScope = scope, version = 3, name = "Oficina") =>
  renderHook(
    ({ version, name }) =>
      useFormDraft("company-registration", where, { version, values: company(name) }),
    { initialProps: { version, name } },
  );

describe("o que entra no rascunho", () => {
  it("guarda só os campos da lista do formulário; senha, certificado, chave e segredo ficam fora", () => {
    const leaked = {
      ...company("Oficina"),
      password: "senha-sintetica",
      certificate: "MIIC-sintetico",
      pfx: "cGZ4",
      apiKey: "fnfe_sk_sintetica",
      webhookSecret: "whsec_sintetico",
      token: "tok",
    };
    expect(sanitize("company-registration", leaked)).toEqual(company("Oficina"));
    // Inside a declared group or list item, too.
    expect(
      sanitize("company-registration", {
        name: "Oficina",
        address: { ...address, password: "x" },
      }),
    ).toEqual(company("Oficina"));
  });

  it("nenhuma lista de campos nomeia um segredo", () => {
    const names = Object.values(draftAllowlists).flatMap((spec) =>
      Object.entries(spec).flatMap(([key, kind]) =>
        typeof kind === "string" ? [key] : [key, ...("group" in kind ? kind.group : kind.list)],
      ),
    );
    expect(names.length).toBeGreaterThan(10);
    for (const name of names)
      expect([
        name,
        /senha|password|secret|segredo|token|pfx|certific|apikey|key$/i.test(name),
      ]).toEqual([name, false]);
  });
});

describe("recuperação e descarte", () => {
  it("outra pessoa, organização, papel ou acesso à empresa não vê o rascunho", () => {
    typeAndLeave("Oficina Nova");
    for (const other of [
      { ...scope, membershipId: "m2" },
      { ...scope, organizationId: "org2" },
      { ...scope, membershipVersion: 2 },
      { ...scope, accessVersion: "a2" },
      { ...scope, companyId: "c2" },
    ]) {
      expect(hasDraft("company-registration", other)).toBe(false);
      const { result, unmount } = remount(other);
      expect(result.current.values.name).toBe("Oficina");
      unmount();
    }
    expect(hasDraft("company-registration", scope)).toBe(true);
  });

  it("logout, saída da organização ou perda de acesso descartam tudo", () => {
    typeAndLeave("Oficina Nova");
    typeAndLeave("Outra Nova", { ...scope, companyId: "c2" });
    discardDrafts();
    expect(hasDraft("company-registration", scope)).toBe(false);
    expect(remount().result.current.values.name).toBe("Oficina");
  });
});

describe("salvamento", () => {
  it("um descarte durante o envio vence: a resposta tardia não traz o rascunho de volta", () => {
    for (const late of ["saved", "failed"] as const) {
      const { result, unmount } = remount();
      act(() => result.current.edit(company("Enviada")));
      act(() => result.current.submitting());
      unmount();
      // Logout (or another organization) while the save is still in flight.
      discardDrafts();
      act(() => result.current[late]());
      expect([late, hasDraft("company-registration", scope)]).toEqual([late, false]);
      const { result: back, unmount: leave } = remount();
      expect(back.current.restored).toBe(false);
      expect(back.current.values.name).toBe("Oficina");
      leave();
    }
  });
});
