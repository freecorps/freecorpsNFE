import { readFileSync } from "node:fs";
import { referenceLocal } from "../lib/reference-local.mjs";
import { repoRoot } from "../lib/repo-root.mjs";
import { requireLocalBackend } from "../lib/worktree/local-backend.mjs";
import { worktreePaths } from "../lib/worktree/paths.mjs";
import { assertLinkedWorktree } from "../lib/worktree/state.mjs";

const paths = worktreePaths(repoRoot);
assertLinkedWorktree(paths);
requireLocalBackend(paths);
const local = referenceLocal(repoRoot);
const [command, value, generation, reason] = process.argv.slice(2);
if (command === "stage") {
  console.log(await local.stage(readFileSync(value, "utf8")));
} else if (
  command === "current" &&
  ["ncm", "municipalities", "cfop", "cst-ibs-cbs", "cclasstrib", "ccredpres"].includes(value)
) {
  console.log(await local.rpc("query", "referenceImport:current", { dataset: value }));
} else if (command === "publish" && /^\d+$/.test(generation ?? "") && reason) {
  console.log(
    await local.rpc("mutation", "referenceImport:publish", {
      versionId: value,
      expectedGeneration: Number(generation),
      reason,
    }),
  );
} else
  throw new Error(
    "Uso local: stage arquivo.json | current ncm|municipalities|cfop|cst-ibs-cbs|cclasstrib|ccredpres | publish versionId geração motivo",
  );
