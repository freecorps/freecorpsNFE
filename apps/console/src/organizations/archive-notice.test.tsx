// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Id } from "../../../../platform/convex/_generated/dataModel";
import { ArchivedCallout, SandboxClosureCallout } from "./archive-notice";

const keepActive = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({ useMutation: () => keepActive }));
afterEach(() => {
  cleanup();
  keepActive.mockReset();
});

const organizationId = "org" as Id<"organizations">;
const runId = "run" as Id<"coldArchiveRuns">;
// 26/11/2026 at 23:30 in Brasília, already the 27th in UTC.
const eligibleAt = Date.UTC(2026, 10, 27, 2, 30);

const noticeId = "notice" as Id<"sandboxClosureNotices">;
const sandbox = (canAct: boolean, kind: "sandbox" | "free_idle" = "sandbox") => ({
  noticeId,
  kind,
  closeAt: eligibleAt,
  canAct,
});

describe("Aviso de encerramento de organização só com Sandbox (ADR 0009, decisão 2)", () => {
  it("owner ou admin mantém ativa pelo aviso que viu", async () => {
    keepActive.mockResolvedValue(null);
    render(<SandboxClosureCallout organizationId={organizationId} standing={sandbox(true)} />);
    expect(screen.getByRole("status").textContent).toContain("o prazo de 90 dias recomeça");
    fireEvent.click(screen.getByRole("button", { name: "Manter ativa" }));
    await waitFor(() => expect(keepActive).toHaveBeenCalledWith({ organizationId, noticeId }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Aviso da organização sem plano pago parada (ADR 0014, §3)", () => {
  it("owner ou admin mantém ativa, e o prazo de 12 meses recomeça", async () => {
    keepActive.mockResolvedValue(null);
    render(
      <SandboxClosureCallout
        organizationId={organizationId}
        standing={sandbox(true, "free_idle")}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("o prazo de 12 meses recomeça");
    fireEvent.click(screen.getByRole("button", { name: "Manter ativa" }));
    await waitFor(() => expect(keepActive).toHaveBeenCalledWith({ organizationId, noticeId }));
  });
});

describe("Organização em custódia fria (ADR 0009, §3)", () => {
  const custody = (
    state: "frozen" | "archived" | "restoring",
    reason: "free_inactive" | "paid_expired" = "free_inactive",
  ) => ({
    runId,
    reason,
    state,
    archivedAt: state === "archived" ? eligibleAt : null,
  });

  it("em arquivamento só oferece a exportação assistida; na reativação, espera", () => {
    render(<ArchivedCallout standing={custody("frozen")} />);
    let notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Arquivamento da organização em curso.");
    expect(notice.textContent).toContain("90 dias sem atividade");
    expect(notice.textContent).not.toContain("plano em Uso e plano");
    expect(notice.textContent).not.toContain("reativar a organização");
    expect(notice.textContent).toContain("exportação assistida");
    cleanup();
    render(<ArchivedCallout standing={custody("restoring")} />);
    notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Reativação da organização em curso.");
    expect(notice.textContent).toContain("ela não é imediata");
  });
});
