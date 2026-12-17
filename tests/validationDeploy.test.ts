import { expect, it, vi } from "vite-plus/test";
import {
  checkPublication,
  sameRevision,
  publishRevision,
  revisionEligibility,
  requireRehearsalWindow,
} from "../scripts/lib/validation-deploy.mjs";

const sha = "a".repeat(40);
const newer = "b".repeat(40);
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "freecorps/freecorpsNFE",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_SHA: sha,
  CI_TESTED_SHA: sha,
};
const probe = { key: "persistence-v1", nonce: "synthetic", _id: "record", createdAt: 1 };
it("rejects ambiguous GitHub 404s and only accepts an authenticated workflow listing without the writer", async () => {
  const request = vi.fn();
  await expect(requireRehearsalWindow("", request)).rejects.toThrow("authenticated");
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(new Response("", { status: 404 }));
  await expect(requireRehearsalWindow("synthetic-token", request)).rejects.toThrow(
    "authenticate access",
  );
  request
    .mockResolvedValueOnce(Response.json({ object: { sha } }))
    .mockResolvedValueOnce(new Response("", { status: 404 }));
  await expect(requireRehearsalWindow("synthetic-token", request)).rejects.toThrow("Cannot prove");
  request
    .mockResolvedValueOnce(Response.json({ object: { sha } }))
    .mockResolvedValueOnce(Response.json([{ name: "ci.yml" }, { name: "deploy-validation.yml" }]));
  await expect(requireRehearsalWindow("synthetic-token", request)).rejects.toThrow(
    "automatic writer",
  );
  request
    .mockResolvedValueOnce(Response.json({ object: { sha } }))
    .mockResolvedValueOnce(Response.json([{ name: "ci.yml" }, { name: "deploy.yml" }]));
  await expect(requireRehearsalWindow("synthetic-token", request)).resolves.toBeUndefined();
});
function operations() {
  return {
    preflight: vi.fn(async () => {}),
    build: vi.fn(async () => {}),
    probe: vi.fn(async () => probe),
    eligible: vi.fn(async () => true),
    backend: vi.fn(async () => {}),
    frontend: vi.fn(async () => {}),
    smoke: vi.fn(async () => {}),
  };
}
it("rejects another SHA, missing CI, forks, PR merges, pushes and other branches before publication", () => {
  expect(checkPublication(env, sha)).toBe(sha);
  for (const overrides of [
    { CI_TESTED_SHA: newer },
    { CI_TESTED_SHA: "" },
    { GITHUB_SHA: newer },
    { GITHUB_REPOSITORY: "fork/repo" },
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REF: "refs/heads/feat/fiscal-platform-v1" },
  ])
    expect(() => checkPublication({ ...env, ...overrides }, sha)).toThrow();
});
it("finishes both services if the branch advances during publication, then refuses the old queued revision", async () => {
  const ops = operations();
  let current = sha;
  const deployed: string[] = [];
  ops.eligible.mockImplementation(async () => current === sha);
  ops.backend.mockImplementation(async () => {
    deployed.push(`backend:${sha}`);
    current = newer;
  });
  ops.frontend.mockImplementation(async () => {
    deployed.push(`frontend:${sha}`);
  });
  expect((await publishRevision(sha, ops, vi.fn())).state).toBe("validated");
  const next = operations();
  next.backend.mockImplementation(async () => {
    deployed.push(`backend:${newer}`);
  });
  next.frontend.mockImplementation(async () => {
    deployed.push(`frontend:${newer}`);
  });
  await publishRevision(newer, next, vi.fn());
  expect((await publishRevision(sha, ops, vi.fn())).state).toBe("obsolete");
  expect(deployed).toEqual([
    `backend:${sha}`,
    `frontend:${sha}`,
    `backend:${newer}`,
    `frontend:${newer}`,
  ]);
});
it("records partial state after backend publication and recovers by repeating the same compatible revision", async () => {
  const ops = operations();
  const record = vi.fn();
  ops.frontend.mockRejectedValueOnce(new Error("private provider response"));
  await expect(publishRevision(sha, ops, record)).rejects.toThrow("state=partial");
  expect(record.mock.lastCall?.[0]).toMatchObject({
    state: "partial",
    phase: "frontend",
    backendSha: sha,
  });
  expect(JSON.stringify(record.mock.calls)).not.toContain("private provider");
  expect(ops.smoke).not.toHaveBeenCalled();
  expect((await publishRevision(sha, ops, record)).state).toBe("validated");
});
it("does not approve missing persistent data, changed data or a failed authenticated smoke", async () => {
  const ops = operations();
  ops.probe.mockResolvedValueOnce(null as never);
  await expect(publishRevision(sha, ops, vi.fn())).rejects.toThrow("failed-before-publication");
  expect(ops.backend).not.toHaveBeenCalled();
});
it("requires matching full SHAs and disabled fiscal effects", () => {
  const frontend = { sha, environment: "validation" };
  const backend = {
    sha,
    status: "ok",
    appEnv: "validation",
    productEnv: "sandbox",
    fiscalEnv: "disabled",
    issuanceFiscal: "disabled",
  };
  expect(() => sameRevision(sha, frontend, backend)).not.toThrow();
  // A build before #300 (no `issuanceFiscal`) is not the approved revision: the same answer as an
  // older SHA, never another kind of error.
  const { issuanceFiscal: _, ...older } = backend;
  expect(() => sameRevision(sha, frontend, older)).toThrow(
    "Published services do not match the approved validation revision",
  );
  for (const changes of [
    { sha: newer },
    { sha: null },
    { fiscalEnv: "production" },
    { appEnv: "production" },
    { issuanceFiscal: "production" },
    { issuanceFiscal: "" },
  ])
    expect(() => sameRevision(sha, frontend, { ...backend, ...changes })).toThrow();
});
// Each call answers GitHub's compare base...head with the given status, or an HTTP error code.
function compareRequest(...answers: Array<string | number>) {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
    const answer = answers.shift();
    if (typeof answer === "number") return new Response("", { status: answer });
    return Response.json({ status: answer });
  });
}
const older = "c".repeat(40);
it("publica a revisão testada que segue na main, mesmo que a main tenha avançado (#383)", async () => {
  for (const status of ["identical", "ahead"]) {
    const request = compareRequest(status);
    expect(await revisionEligibility(sha, { token: "synthetic", request, env: {} })).toEqual({
      eligible: true,
    });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]![0]).toBe(
      `https://api.github.com/repos/freecorps/freecorpsNFE/compare/${sha}...main?per_page=1`,
    );
    expect(request.mock.calls[0]![1]?.headers).toMatchObject({ Authorization: "Bearer synthetic" });
  }
  // The same as published, newer than it, off main (an old rehearsal), unknown to GitHub or
  // nothing published: the publication goes ahead.
  const cases: Array<[string | null, Array<string | number>]> = [
    [sha, ["ahead"]],
    [older, ["ahead", "ahead"]],
    [older, ["ahead", "diverged"]],
    [older, ["ahead", 404]],
    [null, ["ahead"]],
  ];
  for (const [published, answers] of cases) {
    const request = compareRequest(...answers);
    expect(
      await revisionEligibility(sha, { token: "synthetic", published, request, env: {} }),
    ).toEqual({ eligible: true });
    expect(request).toHaveBeenCalledTimes(answers.length);
  }
  const request = compareRequest("ahead", "ahead");
  await revisionEligibility(sha, { token: "synthetic", published: older, request, env: {} });
  expect(request.mock.calls[1]![0]).toContain(`/compare/${older}...${sha}?per_page=1`);
});
