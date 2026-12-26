import { readLocalConfig } from "./deployment.mjs";
import { fail } from "./exec.mjs";
import { assertBackendPortOwnedByCurrentUser } from "./port-owner.mjs";

/** Config do Convex local, conferida antes de a chave administrativa sair para a porta. */
export function requireLocalBackend(paths) {
  const config = readLocalConfig(paths);
  if (!config) fail("Rode worktree:setup --app platform e worktree:dev primeiro.");
  assertBackendPortOwnedByCurrentUser(config.ports.cloud);
  return config;
}
