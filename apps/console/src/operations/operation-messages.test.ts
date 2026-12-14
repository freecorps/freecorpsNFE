import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import { operationFailure } from "./operation-messages";

const refused = (code: string) => new ConvexError({ code });

it("o monitor recusado diz as duas causas do limite e o responsável que não recebe alertas", () => {
  expect(operationFailure(refused("RATE_LIMITED"), "monitor")).toContain(
    "até 20 por organização e 10 alterações por minuto",
  );
  expect(operationFailure(refused("NOT_FOUND"), "monitor")).toContain("escolha outro responsável");
  expect(operationFailure(refused("ACCESS_DENIED"), "monitor")).toBe(
    "Só proprietários e administradores configuram monitores.",
  );
});

it("remover um monitor que mudou ou sumiu pede para conferir ou recarregar", () => {
  expect(operationFailure(refused("OPERATION_CONFLICT"), "remove")).toContain(
    "O monitor mudou enquanto a página estava aberta.",
  );
  expect(operationFailure(refused("NOT_FOUND"), "remove")).toBe(
    "Este monitor não existe mais. Recarregue a página.",
  );
});

it("retomar sem papel de escrita diz quem pode", () => {
  expect(operationFailure(refused("SCOPE_DENIED"), "control")).toContain(
    "Peça a um proprietário, administrador ou operador.",
  );
});
