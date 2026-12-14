// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  claimDrafts,
  discardCompanyDrafts,
  discardDrafts,
  draftAllowlists,
  draftDifferences,
  hasDraft,
  organizationDraftScope,
  reconcile,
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

  it("um valor fora do tipo declarado torna o rascunho irrecuperável, em vez de meio rascunho", () => {
    expect(sanitize("company-registration", { name: 1, address })).toBeNull();
    expect(sanitize("company-registration", { name: "Oficina" })).toBeNull();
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
  it("um formulário que desmonta e volta no mesmo escopo recupera o que foi digitado", () => {
    expect(hasDraft("company-registration", scope)).toBe(false);
    typeAndLeave("Oficina Nova");
    expect(hasDraft("company-registration", scope)).toBe(true);
    const { result } = remount();
    expect(result.current.restored).toBe(true);
    expect(result.current.values.name).toBe("Oficina Nova");
    expect(result.current.baseVersion).toBe(3);
  });

  it("sem alteração, nada fica guardado", () => {
    typeAndLeave("Oficina");
    expect(hasDraft("company-registration", scope)).toBe(false);
    expect(remount().result.current.restored).toBe(false);
  });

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

  it("um envio bem-sucedido sem versão nova (nada a mudar) tira o aviso de recuperado", () => {
    const { result, unmount } = remount();
    act(() => result.current.edit(company("Enviada")));
    act(() => result.current.submitting());
    const late = result.current;
    unmount();
    const { result: back } = remount();
    expect(back.current.restored).toBe(true);
    expect(back.current.saving).toBe(true);
    act(() => late.saved());
    expect(back.current.saving).toBe(false);
    expect(back.current.restored).toBe(false);
    expect(back.current.values.name).toBe("Oficina");
    expect(hasDraft("company-registration", scope)).toBe(false);
  });
});

describe("conflito com uma versão nova", () => {
  it("sem alteração local, o formulário segue a versão nova", () => {
    const { result, rerender } = remount();
    rerender({ version: 4, name: "Oficina Renomeada" });
    expect(result.current.conflict).toBeNull();
    expect(result.current.values.name).toBe("Oficina Renomeada");
    expect(result.current.baseVersion).toBe(4);
  });

  it("com alteração local, a versão nova vira conflito e nenhum lado é sobrescrito", () => {
    const { result, rerender } = remount();
    act(() => result.current.edit(company("Minha")));
    rerender({ version: 4, name: "Deles" });
    expect(result.current.values.name).toBe("Minha");
    expect(result.current.baseVersion).toBe(3);
    expect(result.current.conflict).toEqual({ version: 4, theirs: company("Deles") });
  });

  it("manter as minhas rebaseia na versão nova; descartar adota a versão salva", () => {
    const { result, rerender } = remount();
    act(() => result.current.edit(company("Minha")));
    rerender({ version: 4, name: "Deles" });
    act(() => result.current.keepMine());
    expect(result.current.conflict).toBeNull();
    expect(result.current.baseVersion).toBe(4);
    expect(result.current.values.name).toBe("Minha");
    rerender({ version: 5, name: "Deles de novo" });
    act(() => result.current.takeTheirs());
    expect(result.current.values.name).toBe("Deles de novo");
    expect(result.current.baseVersion).toBe(5);
    expect(hasDraft("company-registration", scope)).toBe(false);
  });

  it("um rascunho recuperado diante de uma versão mais nova abre em conflito", () => {
    typeAndLeave("Minha");
    const { result } = remount(scope, 4, "Deles");
    expect(result.current.conflict).toEqual({ version: 4, theirs: company("Deles") });
    expect(result.current.values.name).toBe("Minha");
  });

  it("um rascunho igual à versão nova não pede decisão", () => {
    typeAndLeave("Igual");
    const { result } = remount(scope, 4, "Igual");
    expect(result.current.conflict).toBeNull();
    expect(result.current.baseVersion).toBe(4);
    expect(result.current.restored).toBe(false);
  });

  it("reconcile ignora a mesma versão e a versão já em conflito", () => {
    const same = (a: string, b: string) => a === b;
    const state = { baseVersion: 1, base: "a", mine: "b", conflict: null };
    expect(reconcile(state, { version: 1, values: "z" }, same)).toBe(state);
    const conflicted = reconcile(state, { version: 2, values: "c" }, same);
    expect(reconcile(conflicted, { version: 2, values: "c" }, same)).toBe(conflicted);
  });

  it("a comparação aponta só os campos diferentes, inclusive de itens de lista", () => {
    expect(
      draftDifferences("company-registration", company("Deles"), {
        name: "Deles",
        address: { ...address, city: "Jundiaí" },
      }),
    ).toEqual([{ path: ["address", "city"], theirs: "Campinas", mine: "Jundiaí" }]);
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
  it("o rascunho do nome de um projeto não aparece no de outro", () => {
    typeName("p1", "Novo nome");
    expect(hasDraft("project-name", organizationDraftScope(org, "p1"))).toBe(true);
    expect(hasDraft("project-name", organizationDraftScope(org, "p2"))).toBe(false);
  });
  it("sobrevive ao descarte de uma empresa e vai embora com outro membership", () => {
    typeName("p1", "Novo nome");
    discardCompanyDrafts("c1");
    // The discard advanced the generation; a fresh form of the same scope still reads it.
    expect(hasDraft("project-name", organizationDraftScope(org, "p1"))).toBe(true);
    claimDrafts({ membershipId: "m1", membershipVersion: 2 });
    expect(hasDraft("project-name", organizationDraftScope(org, "p1"))).toBe(false);
  });
  it("a versão textual muda só quando o texto salvo muda", () => {
    expect(textVersion("Equipe")).toBe(textVersion("Equipe"));
    expect(textVersion("Equipe")).not.toBe(textVersion("Equipe "));
  });
});
