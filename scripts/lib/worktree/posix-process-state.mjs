// Coluna `stat` do `ps`. Um processo com várias threads que recebe SIGKILL pode
// mostrar o líder como zumbi (`Zl`) enquanto as outras threads ainda saem. Elas
// dividem a tabela de arquivos, então portas e arquivos só se fecham quando a
// última termina. Só `Z` sem `l` é um processo que já não segura recursos.
export function isFinishedZombie(state) {
  return Boolean(state?.startsWith("Z")) && !state.includes("l");
}
