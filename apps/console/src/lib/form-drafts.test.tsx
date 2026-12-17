// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  claimDrafts,
  discardCompanyDrafts,
  discardDrafts,
  draftAllowlists,
  hasDraft,
  organizationDraftScope,
  sanitize,
  textVersion,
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

  it("valores com um campo fora da lista não chegam ao armazenamento", () => {
    const { result, unmount } = renderHook(() =>
      useFormDraft("company-registration", scope, {
        version: 3,
        // @ts-expect-error -- a form whose values carry a field outside the allowlist does not compile.
        values: { ...company("Oficina"), password: "senha-sintetica" as string },
      }),
    );
    act(() => result.current.edit({ ...company("Nova"), password: "outra-senha" }));
    unmount();
    const { result: back } = remount();
    expect(back.current.restored).toBe(true);
    expect(back.current.values).toEqual(company("Nova"));
    expect(JSON.stringify(back.current.values)).not.toContain("senha");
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

  it("perder o acesso a uma empresa descarta só os rascunhos dela", () => {
    typeAndLeave("Oficina Nova");
    typeAndLeave("Outra Nova", { ...scope, companyId: "c2" });
    discardCompanyDrafts("c1");
    expect(hasDraft("company-registration", scope)).toBe(false);
    expect(hasDraft("company-registration", { ...scope, companyId: "c2" })).toBe(true);
  });

  it("a organização confirmada com outro membership ou versão descarta os anteriores", () => {
    typeAndLeave("Oficina Nova");
    claimDrafts(scope);
    expect(hasDraft("company-registration", scope)).toBe(true);
    claimDrafts({ membershipId: "m1", membershipVersion: 2 });
    expect(hasDraft("company-registration", scope)).toBe(false);
  });

  it("um evento atrasado de um formulário aberto antes do descarte não traz o rascunho de volta", () => {
    const { result, unmount } = remount();
    act(() => result.current.edit(company("Antes")));
    discardDrafts();
    // The old form is still on screen for a moment; what it writes now is ignored.
    act(() => result.current.edit(company("Depois do logout")));
    unmount();
    expect(hasDraft("company-registration", scope)).toBe(false);
    expect(remount().result.current.values.name).toBe("Oficina");
  });

  it("um formulário já desmontado não escreve mais", () => {
    const { result, unmount } = remount();
    const late = result.current;
    unmount();
    act(() => late.edit(company("Tarde demais")));
    expect(hasDraft("company-registration", scope)).toBe(false);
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

describe("formulários curtos da organização (#673)", () => {
  const org = { id: "org", membershipId: "m1", membershipVersion: 1 };
  const typeName = (subject: string, name: string) => {
    const { result, unmount } = renderHook(() =>
      useFormDraft("project-name", organizationDraftScope(org, subject), {
        version: textVersion("Antigo"),
        values: { name: "Antigo" as string },
      }),
    );
    act(() => result.current.edit({ name }));
    unmount();
  };
  it("sobrevive ao descarte de uma empresa e vai embora com outro membership", () => {
    typeName("p1", "Novo nome");
    discardCompanyDrafts("c1");
    // The discard advanced the generation; a fresh form of the same scope still reads it.
    expect(hasDraft("project-name", organizationDraftScope(org, "p1"))).toBe(true);
    claimDrafts({ membershipId: "m1", membershipVersion: 2 });
    expect(hasDraft("project-name", organizationDraftScope(org, "p1"))).toBe(false);
  });
});
