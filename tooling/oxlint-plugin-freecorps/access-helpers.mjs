// Classificação dos helpers de acesso de platform/convex/lib/, lida pela regra
// require-access-helper-in-convex-functions. Cada função exportada de um
// `lib/*Access.ts` está em `checks` (confere quem chama sobre o tenant e recusa
// lançando), em `sessions` (prova só a sessão) ou em `utilities` (auditoria,
// resumo, leitura sem checagem, gate de ambiente e o que responde verdadeiro ou
// falso, que nada garante a quem ignora a resposta);
// `access-helpers.test.ts` reprova um export novo sem classificação.
//
// `wrappers` são funções fora dos `*Access.ts` que conferem o acesso antes de
// ler: contam como checagem para quem as chama, e a própria regra confere, ao
// lintar o módulo delas, que cada uma chama uma checagem antes do banco.

/** Módulo (relativo a platform/convex, sem extensão) → funções que conferem acesso. */
export const checks = {
  "lib/companyAccess": ["requireCompany"],
  "lib/exportAccess": ["exportAllowed", "exportActor"],
  "lib/operationAccess": [
    "projectAccess",
    "authenticateKey",
    "keyInForce",
    "keyAccess",
    "memberAccess",
    "humanAccess",
  ],
  "lib/organizationAccess": ["requireMembership", "requireInsider"],
  "lib/projectAccess": ["integrationActor", "requireProject"],
  "lib/stripeAccess": ["connectionAccess"],
  "lib/webhookAccess": [
    "webhookAccess",
    "endpointAccess",
    "keptWebhookAccess",
    "keptEndpointAccess",
    "subscribedAccess",
  ],
};

/**
 * Provam a sessão e o e-mail verificado, não a participação numa organização: podem vir antes da
 * checagem, sem contar como ela.
 */
export const sessions = {
  "lib/organizationAccess": ["requireUser"],
};

/** Exports dos `*Access.ts` que não conferem quem chama. */
export const utilities = {
  "lib/certificateAccess": [
    "certificateHead",
    "certificateUsable",
    "certificateAudit",
    "certificateSummary",
    "revokeCertificate",
  ],
  "lib/companyAccess": [
    "cleanText",
    "declaredFields",
    "companyCnpj",
    "summary",
    "findCompany",
    "reachableCompanies",
    "reachableCompaniesPage",
    "searchReachableCompanies",
    "companyAudit",
    "onboardingState",
    "companyByCnpj",
    "companyHistory",
  ],
  "lib/environmentAccess": [
    "baseEnvironment",
    "environmentServed",
    "environmentOffered",
    "organizationEnvironmentServed",
    "keyEnvironmentServed",
  ],
  "lib/exportAccess": [
    "assertAssistedDestination",
    "exportStateAt",
    "summarizeExport",
    "summarizePart",
  ],
  "lib/operationAccess": [
    "requiredScope",
    "environmentPurpose",
    // Checks the organization, company and environment, never who asks: an execution with its own
    // source (`issuanceSourceAllowed`) still decides that.
    "companyScopeAccess",
    // Reads the state of a row the caller already authorized; it catches denials, so it proves
    // nothing.
    "integrationStateOf",
    "lostScopes",
    // Says whether a key the caller already reached through its project works now; same reason.
    "keyReachesCompany",
    "requireConsoleRecord",
    "originOf",
    "originsForPage",
  ],
  "lib/organizationAccess": [
    "sessionUser",
    "deny",
    "denialCode",
    "awaitingErasure",
    "findMembership",
    "requireManager",
    "requireOwner",
    "requireRoleGrant",
    "normalizeEmail",
    "organizationName",
    "audit",
    "withdrawMembership",
    "limitOrganizationAction",
    "requireRecentLogin",
    "boundedPagination",
  ],
  "lib/projectAccess": [
    "consoleProject",
    "ensureConsoleProject",
    "canManageProject",
    "validateScopes",
    "requireGrantableCompany",
    "projectGrant",
    "integrationAudit",
    "summarizeProject",
    "summarizeKey",
    "isConsoleProject",
  ],
  "lib/stripeAccess": ["awaitsConfirmation", "connectionsOn", "holdConnections"],
  "lib/webhookAccess": [
    "listedPurpose",
    "validateEndpoint",
    "endpointUrl",
    "subscribedTasks",
    // Answers true or false: it refuses nothing by itself.
    "endpointAllowed",
  ],
};

/** Funções fora dos `*Access.ts` que conferem o acesso antes de ler. */
export const wrappers = {
  "lib/documentCore": ["documentAccess", "loadDocument", "resolveDocumentVersion"],
  "lib/captureCore": ["captureAccess"],
  "lib/issuanceCore": ["issuanceAccess"],
  "lib/nfeIssuanceCore": ["nfeIssuanceAccess"],
  "lib/importCore": ["importAccess", "getFile"],
  documents: ["getDocument", "documentItems", "documentVersions"],
  nfeIssuance: ["getNfeIssuance", "listNfeIssuancePage", "nfeIssuanceRows"],
  imports: ["importDetailPlan"],
  importHistory: ["historyPlan"],
};

/**
 * Funções internas que conferem o acesso antes de tocar em dado. Uma função pública de outro
 * módulo que as chama por `ctx.runQuery/runMutation/runAction(internal.<módulo>.<fn>)` conta
 * como checada; ao lintar o módulo delas, a regra confere que cada uma confere primeiro.
 */
export const delegates = {
  certificates: ["reserve", "authorizeRewrap"],
  contentRead: [
    "documentDetail",
    "documentItemsPage",
    "documentVersionsPage",
    "importDetail",
    "importHistory",
    "spend",
  ],
  nfeIssuanceConsole: ["authorizeLogo"],
};

/** Categorias aceitas no marcador `// freecorps-access: <categoria> — <motivo>`. */
export const exemptions = {
  "sem-tenant":
    "parte só da sessão ou da conta de quem chama: sem dado de organização, ou só das organizações em que a própria função confere a participação",
  ticket: "rota HTTP autorizada por um ticket emitido depois da checagem",
  assinatura: "webhook recebido, autenticado pela assinatura do remetente antes de qualquer efeito",
};
