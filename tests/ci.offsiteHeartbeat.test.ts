import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import { parse } from "yaml";
import { repoUrl } from "../scripts/lib/repo-root.mjs";

type Step = { name?: string; uses?: string; env?: Record<string, string>; run?: string };
type Job = { permissions?: unknown; steps: (Step & { "continue-on-error"?: boolean })[] };
type Workflow = { permissions?: unknown; jobs: Record<string, Job> };

const backup = parse(
  readFileSync(new URL(".github/workflows/offsite-backup.yml", repoUrl), "utf8"),
) as Workflow;

// #677: o monitor externo só enxerga uma parada do agendador se todo disparo o avisar.
it("todo disparo do backup avisa o monitor do agendador antes de qualquer passo que possa falhar, sem token do GitHub", () => {
  const due = backup.jobs.due!;
  const [ping] = due.steps;
  expect(ping!.name).toBe("Ping the scheduler monitor");
  // Um aviso que falha não reprova o disparo nem dispara o check à toa.
  expect(ping!["continue-on-error"]).toBe(true);
  expect(ping!.env).toEqual({ HEARTBEAT_URL: "${{ secrets.OFFSITE_BACKUP_HEARTBEAT_URL }}" });
  expect(ping!.run).toContain("https://*) ;;");
  expect(ping!.run).toMatch(/curl -fsS [^\n]*--retry 3[^\n]*"\$HEARTBEAT_URL"/);
  expect(ping!.run).not.toMatch(/GH_TOKEN|GITHUB_TOKEN|github\.token/);
  // O job só ganha leitura do histórico de runs, para espaçar as tentativas (#666).
  expect(due.permissions).toEqual({ contents: "read", actions: "read" });
  expect(backup.permissions).toEqual({ contents: "read" });
});
