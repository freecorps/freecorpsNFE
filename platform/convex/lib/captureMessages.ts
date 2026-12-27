/**
 * What each code of the NF-e capture means to the person (#432): the reason, in plain words, and
 * what to do about it. One place for the capture panel, its action refusals, the Início and the
 * Freecorps alert e-mail (`captureSupervisor.alertMail`, #274), so the console and the on-call
 * read the same words. The words avoid the internals (cursor, stream, NSU, lote): the person
 * reads documents, queries and the Receita. Without React or Convex, so the console, the server
 * and the tests import it as data.
 */
/**
 * What solves the cause (#432), which picks the panel's main action:
 * - `resume`: "Retomar captura" does;
 * - `certificate`: sending or activating the A1, in Certificado;
 * - `usage`: the plan or its quota, in Uso e plano;
 * - `transfer`: a transfer code from the organization that has the capture;
 * - `release`: turning the fiscal capture on again, above;
 * - `support`: only the Freecorps can fix it;
 * - `environment`: nothing, this environment does not query (the Sandbox without a source);
 * - `wait`: the capture goes on by itself, now or after a while;
 * - `none`: information, nothing to do.
 * The server accepts a resume of any cause but a missing A1 or the Receita's block (656) still
 * running; `support`, `usage` and `environment` would only stop again, so there "Retomar captura"
 * is not the main button. A stop with a `wait` or `none` code goes on only when resumed.
 */
export type CaptureAction =
  | "resume"
  | "certificate"
  | "usage"
  | "transfer"
  | "release"
  | "support"
  | "environment"
  | "wait"
  | "none";
export type CaptureMessage = {
  reason: string;
  action: CaptureAction;
  /** "O que fazer: …"; absent when there is nothing to do or to wait for. */
  todo?: string;
  /** When the refusal of an action asks for something else than the panel would. */
  actionTodo?: string;
  /**
   * What the person still does before the resume, on a capture an integration activated, where
   * the integration resumes (#607, `forOrigin`). Also on a code that is not a `resume` but whose
   * `todo` asks to resume.
   */
  beforeResume?: string;
  /** What comes after the resume, which `forOrigin` keeps after the integration's. */
  afterResume?: string;
  /** A condition the integration's resume starts with, when resuming is optional. */
  resumeIf?: string;
  /**
   * Whether a document is at risk, for the alert e-mail (#274), where the default sentence (the
   * capture keeps its point; the Receita keeps each document for 90 days) is not true.
   */
  risk?: string;
};

const SUPPORT =
  "Fale com o suporte da Freecorps antes de retomar, com os detalhes técnicos abaixo.";
const AGAIN =
  "Se acontecer de novo, fale com o suporte da Freecorps com os detalhes técnicos abaixo.";
/** Resume, and support if it stops again: the integration's capture keeps the second part. */
const AGAIN_OR_SUPPORT = { todo: `Retome a captura. ${AGAIN}`, afterResume: AGAIN };
/**
 * Only the owner activates the Sandbox plan, which has limits and is one per person
 * (`plans.claimFree`); managers buy a paid one.
 */
const SANDBOX_PLAN =
  "O Proprietário ativa o plano Sandbox em Uso e plano, se disponível; um plano pago também serve.";
/** A Sandbox cause outside the capture: solve it, then someone resumes. */
const thenResume = (beforeResume: string) => ({
  beforeResume,
  todo: `${beforeResume} Depois, retome a captura.`,
  actionTodo: `${beforeResume} Depois, tente novamente.`,
});
const MANAGERS = "Somente Proprietário ou Administrador pode fazer isso.";

const isNfse = (service: string | undefined) => service === "nfse-distribution";
/**
 * The source the capture reads: in Produção, the Receita or, for the NFS-e (ADR 0018), the ADN;
 * the synthetic one in the Sandbox. `null`, where only the code is known, names none.
 */
export function captureSource(production: boolean | null, service?: string) {
  const of =
    production === null
      ? "a fonte"
      : !production
        ? "a fonte de teste"
        : isNfse(service)
          ? "o Ambiente Nacional da NFS-e"
          : "a Receita";
  const [article, name] = [of[0]!, of.slice(2)];
  return {
    of,
    Of: article.toUpperCase() + of.slice(1),
    from: `d${article} ${name}`,
    to: article === "a" ? `à ${name}` : `ao ${name}`,
    /** Without the article, for a value that opens with it. */
    name: name[0]!.toUpperCase() + name.slice(1),
  };
}

/**
 * Which quota a capture's `QUOTA_EXCEEDED` is: the queries; the notes (`notesQuota`); or, on a
 * plan that counts notes but did not stop on them (`countsNotes` without `notesQuota`), another
 * limit of the plan, said without naming it.
 */
export type CaptureQuota = "queries" | "notes" | "plan";
export const captureQuota = (stream: {
  countsNotes?: boolean | undefined;
  notesQuota?: boolean | undefined;
}): CaptureQuota => (stream.notesQuota ? "notes" : stream.countsNotes ? "plan" : "queries");
const quotaReasons: Record<CaptureQuota, string> = {
  queries: "A organização chegou ao limite de consultas do plano neste período.",
  notes: "A organização chegou ao limite de notas novas do mês em Produção.",
  plan: "A organização chegou a um limite do plano neste período.",
};
function messages(
  production: boolean | null,
  quota: CaptureQuota = "queries",
  service?: string,
): Record<string, CaptureMessage> {
  const s = captureSource(production, service);
  const all: Record<string, CaptureMessage> = {
    // Waits and information of a capture that keeps going.
    SOURCE_COOLDOWN: {
      action: "wait",
      reason: `${s.Of} só aceita a próxima consulta depois de um intervalo.`,
      todo: "Aguarde o horário da próxima consulta; a captura consulta sozinha.",
    },
    SITE_CAPTURE_HOURLY_LIMIT: {
      action: "wait",
      reason: "A captura chegou ao limite de consultas por hora desta empresa.",
      todo: "Nada: ela continua sozinha na hora seguinte.",
    },
    CERTIFICATE_CHANGED: {
      action: "none",
      reason: "O certificado A1 da empresa foi trocado.",
      todo: "Nada: a próxima consulta já usa o certificado novo.",
    },
    NO_DOCUMENTS: { action: "none", reason: "A última consulta não encontrou documentos novos." },
    HISTORY_LIMITED: {
      action: "none",
      reason: `O histórico começa no primeiro registro que ${s.of} ainda tinha.`,
    },
    NSU_GAP: {
      action: "wait",
      reason: "Faltam registros na sequência recebida.",
      todo: `Nada: a captura vai buscá-los um a um, abaixo do limite de consultas ${s.from}.`,
    },
    RECONCILING_GAP: {
      action: "wait",
      reason: `Buscando os registros que faltaram na sequência, abaixo do limite de consultas ${s.from}.`,
    },
    SOURCE_RESULT_UNCERTAIN: {
      action: "wait",
      reason: `Uma consulta saiu, mas a resposta ${s.from} não chegou.`,
      todo: `Nada: a captura confere o que ${s.of} respondeu antes de seguir.`,
    },
    SOURCE_HTTP_ERROR: {
      action: "wait",
      reason: `${s.Of} não respondeu como esperado.`,
      todo: "Nada: a captura confere e tenta de novo em uma hora.",
    },
    CAPTURE_CHANGED: {
      action: "wait",
      reason: "A captura mudou enquanto uma consulta estava em andamento.",
      todo: "Nada: a resposta é conferida antes de seguir.",
    },
    OPERATION_CHANGED: {
      action: "wait",
      reason: "A captura mudou enquanto uma consulta estava em andamento.",
      todo: "Nada: a resposta é conferida antes de seguir.",
    },
    CAPTURE_FISCAL_HALTED: {
      action: "wait",
      reason: "A Freecorps parou por um tempo a captura de NF-e de todas as empresas.",
      todo: "Nada. Ela volta sozinha, sem ação sua; os documentos recebidos continuam disponíveis.",
    },
    CAPTURE_TERMS_PENDING: {
      action: "release",
      reason: "Os termos da captura fiscal mudaram e o prazo para aceitar a nova versão terminou.",
      todo: "Um Proprietário ou Administrador aceita os novos termos acima; as consultas voltam em até uma hora. Os documentos recebidos continuam disponíveis.",
    },
    TRANSFERRED: {
      action: "resume",
      reason: "Captura recebida de outra organização.",
      todo: "Retome a captura para continuar do ponto em que ela parou.",
    },
    PAUSED_BY_USER: {
      action: "resume",
      reason: "Uma pessoa da organização pausou a captura.",
      todo: "Retome a captura para voltar a receber documentos.",
    },
    COMPANY_ARCHIVED: {
      action: "resume",
      reason: "A empresa foi arquivada; os documentos recebidos continuam disponíveis.",
      todo: "Com a empresa ativa de novo, retome a captura para voltar a receber documentos.",
      beforeResume: "Reative a empresa.",
      actionTodo: "Reative a empresa e tente de novo.",
    },
    CAPTURE_RELEASE_WITHDRAWN: {
      action: "release",
      reason: "A captura de NF-e foi desativada; os documentos recebidos continuam disponíveis.",
      todo: "Reative a captura de NF-e acima para voltar a consultar a Receita.",
    },
    // Stops that wait for a person.
    FISCAL_TRANSPORT_DISABLED: production
      ? {
          action: "support",
          reason: "A consulta à Receita está desligada neste ambiente da Freecorps.",
          todo: "Fale com o suporte da Freecorps e retome a captura só depois que o suporte confirmar a correção. Os documentos recebidos continuam disponíveis.",
          beforeResume: "Fale com o suporte da Freecorps e espere a confirmação da correção.",
          afterResume: "Os documentos recebidos continuam disponíveis.",
        }
      : {
          action: "environment",
          reason:
            "O Sandbox não consulta a Receita: a consulta fiscal está desligada neste ambiente.",
          todo: "Nada é obrigatório no teste. “Retomar captura” é opcional e só repete esta tentativa. Para testar com notas, use Importar XML.",
        },
    SOURCE_CONSUMPTION_BLOCKED: {
      action: "resume",
      reason: `${s.Of} bloqueou por cerca de uma hora as consultas deste CNPJ, por excesso de consultas de todos os sistemas que consultam a empresa.`,
      todo: production
        ? "Retome a captura quando terminar a hora de espera, contada da resposta da Receita. Se outro sistema, como o ERP ou o contador, também consulta a Receita por este CNPJ, aumente o intervalo mínimo da captura de NF-e."
        : "Retome a captura quando terminar a hora de espera, contada da resposta da Receita.",
      // The hour runs from the answer, which may be long gone when a resume commits it.
      beforeResume: production
        ? "Espere terminar a hora de espera, contada da resposta da Receita. Se outro sistema, como o ERP ou o contador, também consulta a Receita por este CNPJ, aumente o intervalo mínimo da captura de NF-e."
        : "Espere terminar a hora de espera, contada da resposta da Receita.",
      actionTodo: "Tente novamente depois do horário da próxima consulta.",
    },
    REPEATED_NSU: {
      action: "resume",
      reason: `${s.Of} devolveu de novo documentos que a captura já tinha recebido, e a captura parou para não perder nada.`,
      todo: `Confira se outro sistema, como o ERP ou o contador, consulta ${s.of} por este CNPJ e retome a captura.`,
      beforeResume: `Confira se outro sistema, como o ERP ou o contador, consulta ${s.of} por este CNPJ.`,
    },
    SOURCE_CURSOR_REGRESSION: {
      action: "support",
      reason: `${s.Of} respondeu a partir de um ponto anterior ao que a captura já tinha recebido, e a captura parou para não repetir nem perder documentos.`,
      todo: SUPPORT,
    },
    BATCH_UNAVAILABLE: {
      action: "support",
      reason: `Uma resposta ${s.from} guardada pela captura não pôde ser lida de novo. A captura parou sem perder o ponto em que estava.`,
      todo: SUPPORT,
    },
    BATCH_HASH_MISMATCH: {
      action: "support",
      reason: `Uma resposta ${s.from} guardada pela captura não confere com a recebida. A captura parou sem perder o ponto em que estava.`,
      todo: SUPPORT,
    },
    NSU_CONTENT_CONFLICT: {
      action: "support",
      reason: `${s.Of} mandou um conteúdo diferente para um registro que a captura já tinha recebido. Os documentos anteriores foram mantidos.`,
      todo: SUPPORT,
    },
    SOURCE_RESPONSE_INVALID: {
      action: "support",
      reason: `A resposta ${s.from} veio num formato que a captura não reconhece. Ela foi guardada para conferência.`,
      todo: SUPPORT,
    },
    SOURCE_CURSOR_UNKNOWN: {
      action: "resume",
      reason: `Chegaram documentos, mas a captura ainda não sabe até onde ${s.of} respondeu.`,
      ...AGAIN_OR_SUPPORT,
    },
    RECONCILIATION_INCOMPLETE: {
      action: "resume",
      reason: "A conferência de uma consulta sem resposta não terminou.",
      ...AGAIN_OR_SUPPORT,
    },
    RECONCILIATION_REQUIRED: {
      action: "resume",
      reason: "Uma consulta sem resposta ainda precisa ser conferida.",
      ...AGAIN_OR_SUPPORT,
      actionTodo: "Retome a captura e espere a conferência terminar antes de transferir.",
    },
    RECONCILIATION_UNAVAILABLE: {
      action: "resume",
      reason: `${s.Of} não tem mais um registro que faltou na sequência.`,
      risk: `Sim: um trecho da sequência já saiu ${s.from} e pode estar perdido. Só a empresa decide se aceita a perda.`,
      todo: "Retome a captura para localizar até onde vai o trecho perdido; depois, decida se aceita a perda.",
      // On an integration's capture too, the owner accepts the loss here (#442).
      afterResume:
        "A captura localiza até onde vai o trecho perdido, e depois o Proprietário decide aqui se aceita a perda.",
    },
    ATTEMPTS_EXHAUSTED: {
      action: "resume",
      reason:
        "A consulta falhou em todas as tentativas permitidas. Nenhum documento recebido foi perdido.",
      ...AGAIN_OR_SUPPORT,
    },
    TASK_FAILED: {
      action: "resume",
      reason: "A consulta falhou por um erro interno. Nenhum documento recebido foi perdido.",
      ...AGAIN_OR_SUPPORT,
    },
    RECOVERY_BUDGET_EXHAUSTED: {
      action: "support",
      reason:
        "A recuperação automática chegou ao limite de tentativas. Nenhum documento recebido foi perdido.",
      todo: SUPPORT,
    },
    ACCESS_REVOKED: {
      action: "resume",
      reason:
        "Mudou o acesso que mantinha a captura: o papel de quem a iniciou, o projeto que a ativou ou o certificado.",
      todo: "Confira os acessos e o certificado e retome a captura.",
      beforeResume: "Confira os acessos e o certificado.",
    },
    CERTIFICATE_UNAVAILABLE: {
      action: "certificate",
      reason: "A empresa não tem um certificado A1 válido e ativo.",
      todo: production
        ? "Envie ou ative o certificado A1 da empresa em Certificado; a captura volta sozinha."
        : "Envie ou ative o certificado A1 da empresa em Certificado e retome a captura.",
      ...(production
        ? {}
        : { beforeResume: "Envie ou ative o certificado A1 da empresa em Certificado." }),
      actionTodo: "Envie ou ative o certificado A1 da empresa em Certificado e tente novamente.",
    },
    CAPTURE_FISCAL_DENIED: {
      action: "resume",
      reason:
        "A captura de NF-e não pôde consultar a Receita: a ativação ou o certificado A1 da empresa não vale mais.",
      todo: "Confira a captura de NF-e e o certificado A1 da empresa e retome a captura.",
      beforeResume: "Confira a captura de NF-e e o certificado A1 da empresa.",
    },
    QUOTA_EXCEEDED: {
      action: "usage",
      reason: quotaReasons[quota],
      todo: production
        ? "A captura volta sozinha quando houver cota ou capacidade disponível. Cotas mensais renovam no próximo período; estoque ocupado exige mudança de plano."
        : "Retome a captura quando houver cota.",
      ...(production ? {} : { beforeResume: "Espere até haver cota." }),
    },
    PLAN_INACTIVE: {
      action: "usage",
      reason: "A organização não tem um plano em vigência.",
      todo: production
        ? "Um proprietário ou administrador renova ou contrata o plano em Uso e plano ou, no Personalizado, com o suporte; a captura volta sozinha quando ele estiver em vigência."
        : "Retome a captura quando houver um plano em vigência.",
      ...(production ? {} : { beforeResume: "Espere até haver um plano em vigência." }),
    },
    PLAN_REQUIRED: production
      ? {
          action: "usage",
          reason:
            "Esta captura exige um plano pago atribuído à organização, com cotas de notas ou de consultas e de bytes. O plano Sandbox não inclui Produção.",
          todo: "Um proprietário ou administrador contrata o plano em Uso e plano; a captura volta sozinha quando ele estiver em vigência.",
          actionTodo:
            "Um proprietário ou administrador contrata o plano em Uso e plano; os documentos já recebidos continuam disponíveis.",
        }
      : {
          // Any plan admits the Sandbox, and only Produção resumes by itself (#1416).
          action: "usage",
          reason:
            "A organização não tem um plano atribuído com cotas. O plano Sandbox, sem custo, serve.",
          ...thenResume(SANDBOX_PLAN),
        },
    CAPACITY_INVENTORY_REQUIRED: {
      action: "usage",
      reason: "O inventário de capacidade da organização está pendente.",
      // Only Produção is checked again when the count ends (`resumeOrganizationCaptures`, #1443).
      ...(production
        ? {
            todo: "Solicite a conferência à Freecorps. A captura volta a ser avaliada após o inventário.",
          }
        : thenResume("Solicite a conferência à Freecorps e espere o fim dela.")),
    },
    CAPTURE_INACTIVE: {
      action: "resume",
      reason: "A captura não estava mais ativa quando a consulta ia sair.",
      todo: "Retome a captura se quiser voltar a receber documentos.",
      resumeIf: "Se quiser voltar a receber documentos",
    },
    FISCAL_PROOF_DENIED: {
      action: "support",
      reason: "Esta consulta da prova fiscal não foi autorizada.",
      todo: "Fale com o suporte da Freecorps.",
    },
    FISCAL_PROOF_STEP_COMPLETE: {
      action: "support",
      reason: "A etapa autorizada da prova fiscal terminou.",
      todo: "A próxima etapa depende de nova autorização da Freecorps.",
    },
    // Refusals of an action.
    STREAM_CONFLICT: {
      action: "transfer",
      reason: "Outra organização já captura esta empresa.",
      todo: "Peça a ela um código de transferência.",
    },
    TRANSFER_NOT_FOUND: {
      action: "transfer",
      reason: "Nenhuma outra organização tem uma captura desta empresa para transferir.",
      todo: `Confira o código com a organização de origem. Se não houver transferência, use ${production ? "Iniciar captura de NF-e" : "Ativar captura de NF-e no sandbox"}.`,
    },
    OPERATION_CONFLICT: {
      action: "none",
      reason: "A captura mudou em outra sessão.",
      todo: "Confira os dados atualizados e tente novamente.",
    },
    GAP_NOT_ACCEPTABLE: {
      action: "none",
      reason: "A captura mudou e não há perda a aceitar agora.",
      todo: "Confira os dados atualizados.",
    },
    GAP_CONFIRMATION_MISMATCH: {
      action: "none",
      reason: "O trecho perdido mudou desde que você abriu a confirmação.",
      todo: "Confira os dados atualizados.",
    },
    GAP_REASON_INVALID: {
      action: "none",
      reason:
        "O motivo não foi aceito: ele precisa ter texto, sem caracteres especiais, em até 500 caracteres.",
      todo: "Revise o motivo e confirme de novo. Nada foi aceito.",
    },
    INTEGRATION_ACCESS_REVOKED: {
      action: "none",
      reason:
        "O projeto que ativou esta captura perdeu o acesso a ela: a chave foi revogada ou venceu, o projeto foi desativado ou a concessão da empresa mudou.",
      todo: "Nada foi aceito. Peça a quem administra o projeto que retome a captura com uma chave válida; depois, a perda pode ser aceita aqui.",
    },
    CAPTURE_PAUSED: {
      action: "resume",
      reason: "A captura está pausada.",
      todo: "Retome a captura antes de sincronizar.",
    },
    CAPTURE_DEMONSTRATION_DENIED: {
      action: "none",
      reason: "Empresas de demonstração não usam a captura.",
    },
    CAPTURE_COMPANY_UNSUPPORTED: {
      action: "none",
      reason:
        "A consulta de CT-e exige o CNPJ numérico da empresa e a UF no endereço dela. CNPJ alfanumérico ainda não é aceito por esse serviço.",
      todo: "Confira a UF no cadastro da empresa e tente de novo.",
    },
    ORGANIZATION_CLOSED: { action: "none", reason: "A organização está em encerramento." },
    RATE_LIMITED: {
      action: "wait",
      reason: "Muitas tentativas.",
      todo: "Aguarde um minuto e tente novamente.",
    },
    ACCESS_DENIED: { action: "none", reason: MANAGERS },
    SCOPE_DENIED: { action: "none", reason: MANAGERS },
  };
  return isNfse(service) ? { ...all, ...nfseMessages(production) } : all;
}

const UNKNOWN: CaptureMessage = {
  action: "support",
  reason: "A captura parou por um motivo que este painel ainda não descreve.",
  todo: SUPPORT,
};

/** The panel's words for a code, or `null` without one. An unknown code still says something. */
export function captureMessage(
  code: string | null | undefined,
  production: boolean | null,
  /** Which quota a `QUOTA_EXCEEDED` is (`captureQuota`). */
  quota: CaptureQuota = "queries",
  service?: string,
): CaptureMessage | null {
  if (!code) return null;
  // Own entries only: a code like "toString" is not a message.
  const all = messages(production, quota, service);
  if (Object.hasOwn(all, code)) return all[code]!;
  // A refusal of the source by its own code (cStat), kept by the stream as `SOURCE_<cStat>`.
  const status = /^SOURCE_(\d{3})$/.exec(code)?.[1];
  const s = captureSource(production, service);
  if (status === "108" || status === "109")
    return {
      action: "wait",
      reason: `${s.Of} está fora do ar ou em manutenção (código ${status}).`,
      todo: "Nada: a captura tenta de novo em uma hora.",
    };
  // A query past the source's last NSU (NT 2014.002). The harmless case, a probe after an
  // uncertain result that found nothing, comes from `stopMessage` with `sourceEnd` (#274).
  if (status === "589")
    return {
      action: "support",
      reason: `${s.Of} recusou a consulta: o registro pedido está além do último que ela tem para a empresa (código 589).`,
      todo: SUPPORT,
      risk: "Talvez: a recusa não confirma onde a sequência termina. A captura guardou o ponto em que parou; confira os números dos detalhes técnicos antes de retomar.",
    };
  // The capture retries a 999 by itself and stops only on the third in a row (#195).
  if (status === "999")
    return {
      action: "resume",
      reason: `${s.Of} respondeu com um erro dela, sem apontar problema na consulta (código 999). A captura tenta de novo sozinha duas vezes; no terceiro erro seguido, ela para.`,
      ...AGAIN_OR_SUPPORT,
    };
  if (status)
    return {
      action: "support",
      reason: `${s.Of} recusou a consulta (código ${status}).`,
      todo: SUPPORT,
    };
  return UNKNOWN;
}

/**
 * What a code says by itself, for the operation and its audit (#1436), which know neither the
 * source nor whether the capture stopped: the first sentence of the reason, without its period.
 * The rest (what the capture does next, what was kept) belongs to the panel, which reads the
 * state. `undefined` when the capture does not know the code.
 */
export function captureCause(code: string): string | undefined {
  const found = [undefined, "nfse-distribution"]
    .map((service) => captureMessage(code, null, undefined, service)!)
    .find((message) => message !== UNKNOWN);
  return found?.reason.split(/\.(?:\s|$)/, 1)[0];
}

/**
 * A production capture stopped by the Freecorps cut by variable, with the capture on again
 * (#601): the server marks it (`captures.get`, `freecorpsCut`), since its code alone
 * (`ACCESS_REVOKED`, `FISCAL_TRANSPORT_DISABLED`) is also a real loss of access.
 */
const FREECORPS_CUT: CaptureMessage = {
  action: "resume",
  reason:
    "A Freecorps pausou a captura de NF-e de todas as empresas, e esta captura parou durante a pausa. Nenhum documento recebido foi perdido.",
  todo: "Retome a captura: ela continua do ponto em que parou.",
  afterResume: "A captura continua do ponto em que parou.",
};

/**
 * The harmless 589 (#274): a query of the next document after an uncertain result, answered with
 * `ultNSU` and `maxNSU` at the checkpoint or zeroed and no known gap (`rejectedProbeReachedEnd`). Nothing was left
 * behind; the resume reads the queue again from the same point once the source's hour is over.
 */
function sourceEndMessage(production: boolean): CaptureMessage {
  const s = captureSource(production);
  return {
    action: "resume",
    reason: `${s.Of} informou que não há documento depois do último que a captura recebeu (código 589). Nenhum documento foi perdido.`,
    todo: "Retome a captura depois do horário da próxima consulta; ela continua do ponto em que parou.",
    beforeResume: "Espere o horário da próxima consulta.",
    afterResume: "A captura continua do ponto em que parou.",
    risk: "Não: não havia documento depois do último recebido, e o ponto da captura foi mantido.",
  };
}

/** What the panel says of a stopped capture without a known code. */
export const UNEXPLAINED_STOP: CaptureMessage = {
  action: "resume",
  reason: "A captura parou e não consulta a fonte até alguém agir.",
  ...AGAIN_OR_SUPPORT,
};

/** The same stop of an NFS-e capture, by its own switches (ADR 0018, §2). */
const NFSE_FREECORPS_CUT: CaptureMessage = {
  ...FREECORPS_CUT,
  reason:
    "A Freecorps pausou a captura de NFS-e de todas as empresas, e esta captura parou durante a pausa. Nenhum documento recebido foi perdido.",
};

/**
 * The codes of an NFS-e stream (ADR 0018) whose words differ from the NF-e's: the source is the
 * ADN, whose queue has no known deadline, no query limit known and no recovery one by one, and
 * the release and the general stop are its own.
 */
const nfseMessages = (production: boolean | null): Record<string, CaptureMessage> => ({
  CAPTURE_FISCAL_HALTED: {
    action: "wait",
    reason: "A Freecorps parou por um tempo a captura de NFS-e de todas as empresas.",
    todo: "Nada. Ela volta sozinha, sem ação sua; os documentos recebidos continuam disponíveis.",
  },
  CAPTURE_RELEASE_WITHDRAWN: {
    action: "release",
    reason: "A captura de NFS-e foi desativada; os documentos recebidos continuam disponíveis.",
    todo: "Ative de novo a captura de NFS-e acima para voltar a consultar o Ambiente Nacional.",
  },
  FISCAL_TRANSPORT_DISABLED: production
    ? {
        action: "support",
        reason:
          "A consulta ao Ambiente Nacional da NFS-e está desligada neste ambiente da Freecorps.",
        todo: "Fale com o suporte da Freecorps e retome a captura só depois que o suporte confirmar a correção. Os documentos recebidos continuam disponíveis.",
        beforeResume: "Fale com o suporte da Freecorps e espere a confirmação da correção.",
        afterResume: "Os documentos recebidos continuam disponíveis.",
      }
    : {
        action: "environment",
        reason:
          "O Sandbox não consulta o Ambiente Nacional da NFS-e: a consulta fiscal está desligada neste ambiente.",
        todo: "Nada é obrigatório no teste. “Retomar captura” é opcional e só repete esta tentativa. A captura de NFS-e lê notas reais em Produção.",
      },
  CAPTURE_FISCAL_DENIED: {
    action: "resume",
    reason:
      "A captura não pôde consultar o Ambiente Nacional da NFS-e: a ativação ou o certificado A1 da empresa não vale mais.",
    todo: "Confira a captura de NFS-e e o certificado A1 da empresa e retome a captura.",
    beforeResume: "Confira a captura de NFS-e e o certificado A1 da empresa.",
  },
  CAPTURE_COMPANY_UNSUPPORTED: {
    action: "none",
    reason:
      "O Ambiente Nacional da NFS-e só aceita consulta por CNPJ numérico. O CNPJ alfanumérico desta empresa ainda não é aceito.",
  },
  // Reading does not consume the ADN's queue: the same page is asked again.
  SOURCE_RESULT_UNCERTAIN: {
    action: "wait",
    reason: `Uma consulta saiu, mas a resposta ${captureSource(production, "nfse-distribution").from} não chegou.`,
    todo: "Nada: a captura consulta de novo do mesmo ponto.",
  },
  ADN_RATE_LIMITED: {
    action: "wait",
    reason: "O Ambiente Nacional da NFS-e pediu uma pausa nas consultas.",
    todo: "Nada: a captura consulta de novo sozinha.",
  },
  ADN_UNAVAILABLE: {
    action: "wait",
    reason: "O Ambiente Nacional da NFS-e está fora do ar ou em manutenção.",
    todo: "Nada: a captura consulta de novo sozinha.",
  },
  ADN_ACCESS_DENIED: {
    action: "resume",
    reason:
      "O Ambiente Nacional da NFS-e recusou três vezes seguidas o acesso com o certificado da empresa.",
    todo: `Confira o certificado A1 da empresa e retome a captura. ${AGAIN}`,
    beforeResume: "Confira o certificado A1 da empresa.",
    afterResume: AGAIN,
  },
  ADN_XML_UNREADABLE: {
    action: "support",
    reason:
      "O Ambiente Nacional da NFS-e entregou um registro sem XML legível. A captura parou antes dele, sem pulá-lo.",
    todo: SUPPORT,
  },
  NSU_GAP: {
    action: "support",
    reason:
      "Faltam registros na sequência recebida do Ambiente Nacional da NFS-e. A captura parou antes da falta, sem pulá-la.",
    todo: SUPPORT,
  },
  REPEATED_NSU: {
    action: "resume",
    reason: "O Ambiente Nacional da NFS-e devolveu só documentos que a captura já tinha recebido.",
    ...AGAIN_OR_SUPPORT,
  },
  NSU_CONTENT_CONFLICT: {
    action: "support",
    reason:
      "O Ambiente Nacional da NFS-e devolveu outro conteúdo para um registro já recebido. O original recebido foi mantido.",
    todo: SUPPORT,
  },
  SOURCE_RESPONSE_INVALID: {
    action: "support",
    reason:
      "A resposta do Ambiente Nacional da NFS-e veio num formato que a captura não reconhece. Ela foi guardada para conferência.",
    todo: SUPPORT,
  },
});

/**
 * The words for a stopped capture: the Freecorps cut when the server says so, the harmless 589
 * when it says the source has nothing after the checkpoint (`sourceEnd`), else its code.
 */
export function stopMessage(
  stream: {
    code?: string | null | undefined;
    freecorpsCut?: boolean | undefined;
    sourceEnd?: boolean | undefined;
    notesQuota?: boolean | undefined;
    countsNotes?: boolean | undefined;
    service?: string | undefined;
  },
  production: boolean,
): CaptureMessage | null {
  if (production && stream.freecorpsCut)
    return isNfse(stream.service) ? NFSE_FREECORPS_CUT : FREECORPS_CUT;
  if (stream.sourceEnd && stream.code === "SOURCE_589") return sourceEndMessage(production);
  return captureMessage(stream.code, production, captureQuota(stream), stream.service);
}

/** Who activated a capture, as `captures.get` and the Início say it (`recordOrigin`). */
export type CaptureOrigin = { kind: "console" | "integration"; integration: string | null };

/**
 * The resume of an integration's capture, which only the integration does, by the API (#607), in
 * the route of its service.
 */
export function integrationResume(
  integration: string | null,
  condition?: string,
  service?: string,
) {
  const by = `com a ação resume em POST /v1/connections/${service?.replace(/-distribution$/, "") ?? "nfe"}.`;
  const sentence = integration
    ? `o projeto “${integration}” precisa retomar a captura, ${by}`
    : `o projeto que ativou a captura precisa retomá-la, ${by}`;
  return condition ? `${condition}, ${sentence}` : sentence[0]!.toUpperCase() + sentence.slice(1);
}

/**
 * "O que fazer" of an integration's capture (#607), where the console has no "Retomar captura":
 * what the person still does, that the integration resumes, then `after` (by default what
 * follows the resume on the card). `null` when the console's words stay: a console capture, or a
 * cause the resume does not solve.
 */
export function integrationTodo(
  message: CaptureMessage,
  origin: CaptureOrigin,
  after = message.afterResume,
  service?: string,
): string | null {
  if (origin.kind === "console" || (message.action !== "resume" && !message.beforeResume))
    return null;
  return [
    message.beforeResume,
    integrationResume(origin.integration, message.resumeIf, service),
    after,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The words for whoever reads a capture of `origin`; the reason and the `action` stay. */
export function forOrigin(
  message: CaptureMessage,
  origin: CaptureOrigin,
  service?: string,
): CaptureMessage {
  const todo = integrationTodo(message, origin, message.afterResume, service);
  return todo === null ? message : { ...message, todo };
}

/** Whether `code` is one the panel knows by name (unknown ones get the generic words). */
export const knownCaptureCode = (code: string, production: boolean, service?: string) =>
  Object.hasOwn(messages(production, "queries", service), code) || /^SOURCE_\d{3}$/.test(code);

/** A refused action in one sentence or two: why, then what to do. */
export function captureFailureText(
  code: string,
  production: boolean,
  service?: string,
): string | null {
  if (!knownCaptureCode(code, production, service)) return null;
  const message = captureMessage(code, production, "queries", service)!;
  const todo = message.actionTodo ?? message.todo;
  return todo ? `${message.reason} ${todo}` : message.reason;
}

/** Refusals of turning the fiscal capture on or off, or of changing its interval. */
const releaseMessages: Record<string, string> = {
  CAPTURE_RELEASE_UNAVAILABLE: "A captura de NF-e não está disponível neste ambiente.",
  CAPTURE_RELEASE_DEMONSTRATION_DENIED: "Empresas de demonstração não usam a captura de NF-e.",
  CAPTURE_RELEASE_TERMS_REQUIRED: "Leia e aceite os termos atuais antes de ativar.",
  CAPTURE_RELEASE_INTERVAL_INVALID: "Escolha um intervalo entre 1 e 24 horas.",
  CAPTURE_RELEASE_CERTIFICATE_REQUIRED:
    "Envie e ative o certificado A1 da própria empresa, com o mesmo CNPJ, antes de ativar.",
  CAPTURE_RELEASE_BLOCKED:
    "A Freecorps suspendeu a captura de NF-e desta empresa. Fale com o suporte para reativar.",
  CAPTURE_RELEASE_ALREADY_RELEASED: "A captura de NF-e já está ativa.",
  CAPTURE_RELEASE_NOT_RELEASED: "A captura de NF-e já está desativada.",
  NFSE_CAPTURE_RELEASE_UNAVAILABLE: "A captura de NFS-e não está disponível neste ambiente.",
  NFSE_CAPTURE_RELEASE_DEMONSTRATION_DENIED:
    "Empresas de demonstração não usam a captura de NFS-e em Produção.",
  NFSE_CAPTURE_TERMS_UNAVAILABLE: "A captura de NFS-e ainda não pode ser ativada.",
  NFSE_CAPTURE_RELEASE_TERMS_REQUIRED: "Leia e aceite os termos atuais antes de ativar.",
  NFSE_CAPTURE_RELEASE_INTERVAL_INVALID: "Escolha um intervalo entre 1 e 24 horas.",
  NFSE_CAPTURE_RELEASE_CERTIFICATE_REQUIRED:
    "Envie e ative o certificado A1 da própria empresa, com o mesmo CNPJ, antes de ativar.",
  NFSE_CAPTURE_RELEASE_BLOCKED:
    "A Freecorps suspendeu a captura de NFS-e desta empresa. Fale com o suporte para reativar.",
  NFSE_CAPTURE_RELEASE_ALREADY_RELEASED: "A captura de NFS-e já está ativa.",
  NFSE_CAPTURE_RELEASE_NOT_RELEASED: "A captura de NFS-e já está desativada.",
  CAPTURE_TERMS_ALREADY_ACCEPTED: "Os termos atuais já foram aceitos para esta empresa.",
  ORGANIZATION_CLOSED: "A organização está em encerramento.",
  RATE_LIMITED: "Muitas tentativas. Aguarde um minuto e tente novamente.",
  SCOPE_DENIED: "Somente Proprietário ou Administrador ativa, desativa ou muda a captura de NF-e.",
};
/** `service` names the capture in the refusals both releases answer with the same code. */
export const releaseFailureText = (code: string, service?: string) =>
  (isNfse(service) && code === "SCOPE_DENIED"
    ? "Somente Proprietário ou Administrador ativa ou desativa a captura de NFS-e."
    : undefined) ??
  (Object.hasOwn(releaseMessages, code) ? releaseMessages[code] : undefined) ??
  "Não foi possível concluir a ação. Confira seu acesso e tente novamente.";

/**
 * The situation of a capture in one badge (#432, #433): the panel's words (`label`)
 * and, where the screen mixes the captures or shows no panel (the list of companies, the company's
 * header), the same words naming the capture: `fiscal`, the NF-e's, or `nfse` (#1133). One
 * vocabulary and one tone for each situation.
 */
export type CaptureSituation =
  | "none"
  | "not-started"
  | "active"
  | "paused"
  | "attention"
  /** The Sandbox does not query the source: it stopped, and nobody has to act (#1518). */
  | "test-stopped"
  | "halted"
  | "terms";
export type SituationTone = "neutral" | "success" | "warning";
const situations: Record<CaptureSituation, { label: string; said: string; tone: SituationTone }> = {
  none: { label: "Sem captura", said: "desativada", tone: "neutral" },
  "not-started": { label: "Captura não iniciada", said: "não iniciada", tone: "neutral" },
  active: { label: "Captura ativa", said: "ativa", tone: "success" },
  paused: { label: "Captura pausada", said: "pausada", tone: "neutral" },
  attention: {
    label: "Captura precisa de atenção",
    said: "precisa de atenção",
    tone: "warning",
  },
  "test-stopped": { label: "Captura de teste parada", said: "parada no teste", tone: "neutral" },
  halted: { label: "Parada pela Freecorps", said: "parada pela Freecorps", tone: "neutral" },
  terms: { label: "Aguardando novos termos", said: "aguardando novos termos", tone: "warning" },
};
/** The badge of a situation: `label` in the panel, `fiscal` or `nfse` outside it. */
export function captureSituation(situation: CaptureSituation) {
  const { label, said, tone } = situations[situation];
  return { label, fiscal: `Captura de NF-e ${said}`, nfse: `Captura de NFS-e ${said}`, tone };
}

/** One query of the history (#433), as `captures.history` answers it. */
export type QueryEntry = {
  kind: "query" | "recovery";
  outcome: "answered" | "refused" | "not-sent" | "stopped" | "unanswered" | "running";
  status: string | null;
  code: string | null;
};
/**
 * What came back from one query, in the panel's words: a short result and, when it needs one, the
 * reason, from the same messages the panel uses for the code.
 */
export function queryOutcome(
  entry: QueryEntry,
  production: boolean,
  service?: string,
): { result: string; detail?: string } {
  const s = captureSource(production, service);
  const reason = (code: string | null) =>
    code ? captureMessage(code, production, "queries", service)?.reason : "";
  switch (entry.outcome) {
    case "answered":
      return { result: "Respondida" };
    case "refused":
      if (entry.status === "656")
        return {
          result: "Bloqueada por uma hora",
          detail: captureMessage("SOURCE_CONSUMPTION_BLOCKED", production)!.reason,
        };
      if (entry.status === "108" || entry.status === "109")
        return {
          result: `${s.name} fora do ar (código ${entry.status})`,
        };
      return { result: `Recusada (código ${entry.status ?? "não informado"})` };
    case "not-sent":
      return {
        result: "Não enviada",
        detail: reason(entry.code) || `Nada chegou ${s.to}.`,
      };
    case "stopped":
      return { result: "Não concluída", detail: reason(entry.code) || undefined };
    case "unanswered":
      return {
        result: "Sem resposta",
        detail: `A resposta ${s.from} não chegou; a captura confere antes de seguir.`,
      };
    case "running":
      return { result: "Em andamento" };
  }
}
