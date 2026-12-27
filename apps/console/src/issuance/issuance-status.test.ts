import { describe, expect, it } from "vite-plus/test";
import { operationLabels } from "../../../../platform/convex/lib/operationLabels";
import { issuanceStatus } from "./issuance-status";
import { nfeIssuanceStatus } from "./nfe-issuance-status";

const shown = ({ label, tone }: { label: string; tone: string }) => ({ label, tone });

describe("a emissão e Operação e suporte dão o mesmo nome ao mesmo estado (#1518)", () => {
  it.each(["queued", "running", "retry_wait", "reconciling", "paused"] as const)(
    "%s",
    (operationState) => {
      const view = { state: "processing" as const, operationState };
      expect(shown(issuanceStatus({ ...view, cancellation: null }))).toEqual(
        operationLabels[operationState],
      );
      expect(shown(nfeIssuanceStatus(view))).toEqual(operationLabels[operationState]);
    },
  );

  it("a operação que falhou diz junto que o fisco não deu desfecho", () => {
    const view = { state: "processing" as const, operationState: "failed" };
    const both = { label: "Falhou · sem desfecho", tone: "danger" };
    expect(shown(issuanceStatus({ ...view, cancellation: null }))).toEqual(both);
    expect(shown(nfeIssuanceStatus(view))).toEqual(both);
  });

  it.each([
    ["running", "Cancelamento aguardando o fisco", "warning"],
    ["paused", "Cancelamento pausado", "warning"],
    ["failed", "Cancelamento falhou · sem desfecho", "danger"],
  ])("cancelamento com a operação em %s: %s", (operationState, label, tone) => {
    const status = issuanceStatus({
      state: "authorized",
      operationState: null,
      cancellation: { state: "processing", operationState },
    });
    expect(shown(status)).toEqual({ label, tone });
  });
});
