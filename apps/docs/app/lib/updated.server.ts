import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { todayInBrasilia } from "../../../console/src/lib/format.ts";

const content = fileURLToPath(new URL("../../content/docs/", import.meta.url));

// The day, in Brasília, of the last commit that changed a guide (`path` relative to
// content/docs), as "YYYY-MM-DD". The deploy and the CI check out the whole history
// (fetch-depth: 0). Outside a Git checkout, such as an installation built from a tarball,
// or in a shallow clone, where every file would get the date of the only commit, the
// date is unknown and the page leaves it out instead of guessing.
export function guideUpdated(path: string): string | null {
  try {
    if (git(["rev-parse", "--is-shallow-repository"]) !== "false") return null;
    const committed = git(["log", "-1", "--format=%cI", "--", path]);
    return committed ? todayInBrasilia(Date.parse(committed)) : null;
  } catch {
    return null;
  }
}

function git(args: string[]): string {
  return execFileSync("git", args, {
    cwd: content,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}
