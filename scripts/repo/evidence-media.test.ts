import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { repoRoot } from "../lib/repo-root.mjs";

/**
 * Captura e vídeo de revisão vão anexados à PR, não ao Git: o repositório é
 * público e guarda para sempre cada byte que entra
 * (docs/v1.0/EVIDENCE-STORAGE.md, "Classes e destino"). Mídia no diretório de
 * evidência só entra listada em `docs/v1.0/evidence/media-allowlist.txt`,
 * exceção decidida pelo mantenedor e visível no diff.
 */
const evidenceDir = "docs/v1.0/evidence";
const media = /\.(png|jpe?g|gif|webp|webm|mp4|mov)$/i;

it("só versiona a mídia de evidência listada como exceção", () => {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", evidenceDir], {
    cwd: repoRoot,
    encoding: "utf8",
  })
    .split("\0")
    .filter((path) => media.test(path))
    .map((path) => path.slice(evidenceDir.length + 1));
  const allowed = readFileSync(join(repoRoot, evidenceDir, "media-allowlist.txt"), "utf8")
    .split(/\r?\n/)
    .filter((line) => line !== "" && !line.startsWith("#"));

  const listed = new Set(allowed);
  const present = new Set(tracked);
  // Mídia nova: anexe à PR. Mídia removida: tire a linha da lista também.
  expect({
    naoListada: tracked.filter((path) => !listed.has(path)),
    listadaSemArquivo: allowed.filter((path) => !present.has(path)),
  }).toEqual({ naoListada: [], listadaSemArquivo: [] });
});
