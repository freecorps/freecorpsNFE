import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { repoRoot } from "../lib/repo-root.mjs";

/**
 * O Claude Code só lê skills em `.claude/skills/`; as skills vivem em
 * `.agents/skills/` (.agents/README.md). `.claude/skills` é um symlink
 * versionado para lá, e o teste confere o índice do Git, não a pasta de
 * trabalho: um checkout Windows sem `core.symlinks` grava o link como arquivo.
 * `skills add` no Windows troca o link por uma pasta com junctions.
 */
it(".claude/skills é um symlink versionado para .agents/skills", () => {
  const entries = execFileSync("git", ["ls-files", "--stage", "--", ".claude/skills"], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  expect(entries).toHaveLength(1);
  const [mode, blob, , path] = entries[0]!.split(/\s+/);
  expect({ mode, path }).toEqual({ mode: "120000", path: ".claude/skills" });
  const target = execFileSync("git", ["cat-file", "blob", blob!], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  expect(target).toBe("../.agents/skills");
  expect(existsSync(join(repoRoot, ".agents/skills"))).toBe(true);
});
