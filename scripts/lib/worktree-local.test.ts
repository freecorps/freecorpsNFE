/**
 * As regras de porta são o coração do isolamento entre worktrees: se duas
 * reservas puderem se sobrepor, dois backends brigam e o dev descobre isso pelo
 * pior caminho — um frontend falando com o banco do worktree ao lado.
 */
import { describe, it, expect } from "vite-plus/test";

import {
  isLocalWorktreeSiteUrl,
  isWorktreeConvexPort,
  WORKTREE_CONVEX_PORT_START,
  worktreeSiteUrl,
} from "./worktree-local";

describe("isWorktreeConvexPort", () => {
  // Só a cloud é reservada; a site é sempre a seguinte. Reserva ímpar
  // atravessaria o par do vizinho.
  it("só aceita offset par a partir do início da janela", () => {
    expect(isWorktreeConvexPort(WORKTREE_CONVEX_PORT_START)).toBe(true);
    expect(isWorktreeConvexPort(WORKTREE_CONVEX_PORT_START + 1)).toBe(false);
    expect(isWorktreeConvexPort(WORKTREE_CONVEX_PORT_START + 2)).toBe(true);
  });
});

describe("isLocalWorktreeSiteUrl", () => {
  it("recusa host, esquema e porta de fora", () => {
    expect(isLocalWorktreeSiteUrl("https://localhost:5174")).toBe(false);
    expect(isLocalWorktreeSiteUrl("http://127.0.0.1:5174")).toBe(false);
    expect(isLocalWorktreeSiteUrl("http://freecorpsnfe.app")).toBe(false);
    expect(isLocalWorktreeSiteUrl("http://localhost:9999")).toBe(false);
  });

  // A URL precisa coincidir com a origem reservada.
  it("recusa caminho, query, hash e credencial embutida", () => {
    expect(isLocalWorktreeSiteUrl("http://localhost:5174/app")).toBe(false);
    expect(isLocalWorktreeSiteUrl("http://localhost:5174/?a=1")).toBe(false);
    expect(isLocalWorktreeSiteUrl("http://localhost:5174/#x")).toBe(false);
    expect(isLocalWorktreeSiteUrl("http://u:p@localhost:5174")).toBe(false);
  });

  it("aceita o que o worktreeSiteUrl produz", () => {
    expect(isLocalWorktreeSiteUrl(worktreeSiteUrl(5180))).toBe(true);
  });
});
