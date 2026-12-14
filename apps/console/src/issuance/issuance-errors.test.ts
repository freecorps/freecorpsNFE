import { ConvexError } from "convex/values";
import { expect, it } from "vite-plus/test";
import { issuanceError } from "./issuance-draft";
import { profileError, profileErrorField } from "./nfse-profile-draft";
import { cancelError } from "./issuances";

it.each([
  ["UNAUTHENTICATED", "Sua sessão terminou. Entre novamente para continuar."],
  ["EMAIL_UNVERIFIED", "Verifique seu e-mail antes de continuar."],
  [
    "ORGANIZATION_ARCHIVED",
    "A organização está em arquivo econômico: novas operações ficam paradas até a reativação.",
  ],
  ["ISSUANCE_NOT_CANCELLABLE", "Só uma NFS-e autorizada pode ser cancelada."],
  ["CANCEL_REASON_INVALID", "Descreva o motivo com 15 a 255 caracteres."],
])("o cancelamento recusado com %s diz a causa em vez do código cru", (code, text) => {
  const message = cancelError(new ConvexError({ code }));
  expect(message).toContain(text);
  expect(message).not.toContain(`(${code})`);
});

it("um código que o console não conhece aparece para o suporte, e a falha de rede fala do reenvio", () => {
  expect(cancelError(new ConvexError({ code: "NOVO_CODIGO" }))).toBe(
    "O servidor recusou o cancelamento (NOVO_CODIGO).",
  );
  expect(cancelError(new Error("rede"))).toMatch(/a mesma tentativa não cancela duas vezes/);
});

it.each([
  ["EMAIL_UNVERIFIED", "Verifique seu e-mail antes de continuar."],
  [
    "ORGANIZATION_CLOSED",
    "Esta organização foi encerrada. Só a exportação dos dados continua disponível.",
  ],
  ["QUOTA_EXCEEDED", "Esta operação atingiu o limite do plano."],
  ["RATE_LIMITED", "Muitas tentativas. Aguarde um minuto e tente novamente."],
])("a emissão recusada com %s diz a causa em vez do código cru", (code, text) => {
  const { message } = issuanceError(new ConvexError({ code }));
  expect(message).toContain(text);
  expect(message).not.toContain(`(${code})`);
});

it("na emissão, um código desconhecido aparece para o suporte", () => {
  expect(issuanceError(new ConvexError({ code: "NOVO_CODIGO" })).message).toBe(
    "O servidor recusou o pedido (NOVO_CODIGO). Revise os dados e tente novamente.",
  );
});

it("a organização arquivada se explica uma vez, e o detalhe do servidor completa só a rota e o perfil", () => {
  const archived = issuanceError(
    new ConvexError({
      code: "ORGANIZATION_ARCHIVED",
      message: "Organização em arquivo econômico. Solicite restauração assistida.",
    }),
  ).message;
  expect(archived).toMatch(/^A organização está em arquivo econômico/);
  expect(archived).not.toContain("Solicite restauração assistida");
  expect(
    issuanceError(
      new ConvexError({
        code: "NFSE_ROUTE_PROFILE_INCOMPLETE",
        message: "Falta o regime especial de tributação.",
      }),
    ).message,
  ).toBe(
    "Complete o perfil de emissão NFS-e da empresa com o que esta nota exige. Falta o regime especial de tributação.",
  );
});

it("um código desconhecido mantém o detalhe do servidor, a única explicação que há", () => {
  expect(
    issuanceError(new ConvexError({ code: "NOVO_CODIGO", message: "Explicação nova." })).message,
  ).toBe(
    "O servidor recusou o pedido (NOVO_CODIGO). Revise os dados e tente novamente. Explicação nova.",
  );
});

it("a conferência pelos parâmetros municipais aponta o campo e diz a alíquota e o código (#815)", () => {
  const detail = "A alíquota de 2,5% não confere com a de 2% que o município parametrizou.";
  expect(
    issuanceError(
      new ConvexError({
        code: "ISSUANCE_ISS_RATE_MUNICIPAL_MISMATCH",
        field: "issRate",
        message: detail,
      }),
    ),
  ).toEqual({ message: `Confira a alíquota do ISS. ${detail}`, field: "issRate" });
  const unknown = "O município não parametrizou o código 01.05.01.009 na Sefin Nacional.";
  const error = new ConvexError({
    code: "NFSE_MUNICIPAL_CODE_UNKNOWN",
    activity: 1,
    field: "cTribMun",
    message: unknown,
  });
  expect(profileError(error)).toBe(`Atividade 2: ${unknown}`);
  expect(profileErrorField(error, {} as Parameters<typeof profileErrorField>[1])).toBe(
    "nfse-activity-1-cTribMun",
  );
  expect(issuanceError(new ConvexError({ code: "NFSE_MUNICIPAL_CODE_UNKNOWN" })).message).toBe(
    "Corrija o perfil de emissão NFS-e da empresa.",
  );
});
