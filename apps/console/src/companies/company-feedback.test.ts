import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import { failure } from "../organizations/organization-forms";
import { errorText } from "./company-feedback";

it.each([
  ["empresas", errorText],
  ["organização", failure],
])(
  "em %s, recusa do servidor sem mensagem própria não é tratada como falha de conexão",
  (_area, describe) => {
    const refused = describe(new ConvexError({ code: "NOVO_CODIGO" }));
    expect(refused).not.toContain("conexão");
    expect(refused).toContain("O servidor recusou a ação.");
    expect(describe(new Error("rede"))).toContain("Confira sua conexão");
    expect(describe(new ConvexError({ code: "ORGANIZATION_ARCHIVED" }))).toContain(
      "arquivo econômico",
    );
  },
);
