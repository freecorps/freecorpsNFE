/**
 * A guarda que impede o `prune` de apagar trabalho num merge squash: a PR
 * mergeada só prova a integração se o head dela contém o commit local. O git é
 * o de verdade, num repositório temporário; só o `gh` é trocado (#440).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { needsPullRequestProof } from "../lib/worktree/merged.mjs";
import { createPullRequestProver } from "../lib/worktree/squash.mjs";

type GhResult = { status: number | null; stdout: string; error?: Error };
type RunGh = (command: string, args: string[], options: { cwd: string }) => GhResult;
const criarProva = createPullRequestProver as (
  cwd: string,
  runGh: RunGh,
) => (branch: string, baseBranch: string) => number | null;
const prMergeada = (branch: string, baseBranch: string, cwd: string, runGh: RunGh) =>
  criarProva(cwd, runGh)(branch, baseBranch);
const precisaPerguntar = needsPullRequestProof as (facts: {
  structural: boolean;
  running: boolean;
  dirty: boolean;
  merged: boolean;
}) => boolean;

let repo: string;

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
}

function commit(name: string) {
  writeFileSync(join(repo, name), name);
  git("add", name);
  git("commit", "-q", "-m", name);
  return git("rev-parse", "HEAD");
}

function gh(prs: unknown, status = 0) {
  return () => ({ status, stdout: JSON.stringify(prs) });
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "fnfe-squash-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "teste@example.com");
  git("config", "user.name", "Teste");
  git("config", "commit.gpgsign", "false");
  commit("base");
  git("switch", "-q", "-c", "feat/x");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("mergedPullRequest", () => {
  it("prova o squash quando o head da PR é o commit local", () => {
    const head = commit("trabalho");
    expect(prMergeada("feat/x", "main", repo, gh([{ number: 438, headRefOid: head }]))).toBe(438);
  });

  it("prova o squash quando a PR levou commits que o clone local não tem", () => {
    commit("trabalho");
    const head = commit("sugestao-aplicada-no-github");
    git("reset", "-q", "--hard", "HEAD~1");
    expect(prMergeada("feat/x", "main", repo, gh([{ number: 438, headRefOid: head }]))).toBe(438);
  });

  // O cenário que a guarda existe para barrar: o commit feito depois do merge
  // não está em lugar nenhum, e a branch não pode cair com ele.
  it("não prova nada quando há commit local depois do head da PR", () => {
    const head = commit("trabalho");
    commit("depois-do-merge");
    expect(prMergeada("feat/x", "main", repo, gh([{ number: 438, headRefOid: head }]))).toBeNull();
  });

  it("escolhe, entre as PRs da branch, a que contém o commit local", () => {
    const antiga = commit("primeira-pr");
    const head = commit("segunda-pr");
    const prs = [
      { number: 400, headRefOid: antiga },
      { number: 438, headRefOid: head },
    ];
    expect(prMergeada("feat/x", "main", repo, gh(prs))).toBe(438);
  });

  it("não prova nada com um head que o clone não conhece", () => {
    commit("trabalho");
    const desconhecido = "b".repeat(40);
    expect(
      prMergeada("feat/x", "main", repo, gh([{ number: 438, headRefOid: desconhecido }])),
    ).toBeNull();
  });

  it("não prova nada quando o gh falha, mesmo com saída válida", () => {
    const head = commit("trabalho");
    const prs = [{ number: 438, headRefOid: head }];
    expect(prMergeada("feat/x", "main", repo, gh(prs, 1))).toBeNull();
    const semGh = () => ({ status: 0, stdout: JSON.stringify(prs), error: new Error("ENOENT") });
    expect(prMergeada("feat/x", "main", repo, semGh)).toBeNull();
  });

  it("pergunta ao gh pelas PRs mergeadas da branch na base, no repositório certo", () => {
    const chamadas: Array<{ command: string; args: string[]; cwd: string }> = [];
    prMergeada("feat/x", "main", repo, (command, args, options) => {
      chamadas.push({ command, args, cwd: options.cwd });
      return { status: 0, stdout: "[]" };
    });
    expect(chamadas).toEqual([
      {
        command: "gh",
        args: [
          "pr",
          "list",
          "--head",
          "feat/x",
          "--base",
          "main",
          "--state",
          "merged",
          "--json",
          "number,headRefOid",
        ],
        cwd: repo,
      },
    ]);
  });

  // Um `gh` pendurado custaria o prazo inteiro em cada candidato do prune.
  it("depois da primeira falha do gh, não pergunta de novo na mesma varredura", () => {
    commit("trabalho");
    let chamadas = 0;
    const pendurado = () => {
      chamadas += 1;
      return { status: null, stdout: "", error: new Error("ETIMEDOUT") };
    };
    const prova = criarProva(repo, pendurado);
    expect([prova("feat/x", "main"), prova("feat/y", "main"), prova("feat/z", "main")]).toEqual([
      null,
      null,
      null,
    ]);
    expect(chamadas).toBe(1);
  });

  it("continua perguntando enquanto o gh responde", () => {
    commit("trabalho");
    let chamadas = 0;
    const prova = criarProva(repo, () => {
      chamadas += 1;
      return { status: 0, stdout: "[]" };
    });
    prova("feat/x", "main");
    prova("feat/y", "main");
    expect(chamadas).toBe(2);
  });

  it("não prova nada sem PR mergeada", () => {
    commit("trabalho");
    expect(prMergeada("feat/x", "main", repo, gh([]))).toBeNull();
  });
});

describe("needsPullRequestProof", () => {
  const livre = { structural: false, running: false, dirty: false, merged: false };

  it("só pergunta ao GitHub por quem o git não provou e nenhuma recusa decidiu", () => {
    expect(precisaPerguntar(livre)).toBe(true);
    expect(precisaPerguntar({ ...livre, structural: true })).toBe(false);
    expect(precisaPerguntar({ ...livre, running: true })).toBe(false);
    expect(precisaPerguntar({ ...livre, dirty: true })).toBe(false);
    expect(precisaPerguntar({ ...livre, merged: true })).toBe(false);
  });
});
