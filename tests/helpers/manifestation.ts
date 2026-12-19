import { vi } from "vite-plus/test";
import { api, internal } from "../../platform/convex/_generated/api";
import type { Id } from "../../platform/convex/_generated/dataModel";
import { encryptCertificate } from "../../platform/convex/lib/certificateCrypto";
import * as certificateTransport from "../../platform/convex/lib/certificateTransport";
import { MANIFEST_TERMS_VERSION } from "../../platform/convex/lib/manifestationTerms";
import { outcomeOf } from "../../platform/convex/lib/manifestationValues";
import { syntheticCertificate } from "./certificates";
import { distributionXml } from "./distribution";
import { fixture as corpus } from "./nfe-corpus";
import { loginAgain, person } from "./platform";
import { CNPJ, respond, siteFixture } from "./siteCapture";

/**
 * Fixtures of the awareness suites (#590): a released company of the hosted site whose capture
 * brought one summary, with a synthetic A1 that really signs. Every call to the network is
 * replaced by answers the test writes, so nothing here reaches a tax authority nor proves that one
 * registers the event.
 */

/** The note of the corpus: authorized on 12/09/2026, so its awareness is due until 22/09/2026. */
export const KEY = "35260911222333000181550010000000691123456787";
export const NOW = Date.parse("2026-09-14T09:00:00-03:00");
export const HOUR = 3_600_000;
export const PROTOCOL = "891260000000001";
const KEYRING = { active: "k1", keys: { k1: "ab".repeat(32) } };

const NS = "http://www.portalfiscal.inf.br/nfe";
const batch = (lot: string, status: string, rest = "") =>
  `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="${NS}/wsdl/NFeRecepcaoEvento4"><retEnvEvento xmlns="${NS}" versao="1.00"><idLote>${lot}</idLote><tpAmb>1</tpAmb><verAplic>SINTETICO</verAplic><cOrgao>91</cOrgao><cStat>${status}</cStat><xMotivo>Resposta sintetica</xMotivo>${rest}</retEnvEvento></nfeResultMsg></soap:Body></soap:Envelope>`;

/** One request of the event as it left, read from its SOAP body. */
export type SentEvent = { lot: string; event: string; certificate: string; timeoutMs?: number };
export type Reply = (sent: SentEvent) => string | Error | Promise<string | Error>;
/** The batch was refused and no event was processed (`108`, `109`, `656`, `215`). */
export const refused =
  (status: string): Reply =>
  ({ lot }) =>
    batch(lot, status);
/** The event was processed with `status`: `135`/`136` with a protocol, otherwise a refusal. */
export const processed =
  (status: string): Reply =>
  ({ lot }) =>
    batch(
      lot,
      "128",
      `<retEvento versao="1.00"><infEvento><tpAmb>1</tpAmb><verAplic>SINTETICO</verAplic><cOrgao>91</cOrgao><cStat>${status}</cStat><xMotivo>Resposta sintetica</xMotivo><chNFe>${KEY}</chNFe><tpEvento>210210</tpEvento><xEvento>Ciencia da Operacao</xEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>2026-09-14T09:00:01-03:00</dhRegEvento>${status === "135" || status === "136" ? `<nProt>${PROTOCOL}</nProt>` : ""}</infEvento></retEvento>`,
    );
export const timeout: Reply = () => new Error("CERTIFICATE_TIMEOUT");
export const garbage: Reply = () => "<html><body>503 Service Unavailable</body></html>";
/** Runs `during` while the call is open, then answers with `reply`. */
export const meanwhile =
  (during: () => Promise<unknown>, reply: Reply): Reply =>
  async (sent) => {
    await during();
    return reply(sent);
  };

/** Answers the awareness service in order; the last answer repeats. Any other URL is refused. */
export function authority(...replies: Reply[]) {
  const sent: SentEvent[] = [];
  const others: string[] = [];
  const spy = vi
    .spyOn(certificateTransport, "certificateRequest")
    .mockImplementation(async (target) => {
      if (!target.url.startsWith("https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/")) {
        others.push(target.url);
        throw new Error("CERTIFICATE_NETWORK_ERROR");
      }
      const body = target.body ?? "";
      const entry = {
        lot: /<idLote>(\d+)<\/idLote>/.exec(body)![1]!,
        event: /<evento.*<\/evento>/s.exec(body)![0],
        certificate: /<X509Certificate>([^<]+)</.exec(body)![1]!,
        timeoutMs: target.timeoutMs,
      };
      sent.push(entry);
      const reply = await replies[Math.min(sent.length, replies.length) - 1]!(entry);
      if (reply instanceof Error) throw reply;
      return { status: 200, body: Buffer.from(reply, "utf8") };
    });
  return { spy, sent, others };
}

type Base = Awaited<ReturnType<typeof siteFixture>>;
/** Seals a synthetic A1 of `cnpj` as the company's active certificate, replacing the current one. */
export async function installA1(f: Pick<Base, "t" | "scope">, version = 1, cnpj = CNPJ) {
  vi.stubEnv("FNFE_PLATFORM_CERT_KEYS", JSON.stringify(KEYRING));
  const material = syntheticCertificate({ cnpj });
  const { organizationId, companyId } = f.scope;
  return f.t.run(async (ctx) => {
    const head = (await ctx.db
      .query("certificateHeads")
      .withIndex("by_companyId", (q) => q.eq("companyId", companyId))
      .unique())!;
    const { _id, _creationTime, ...previous } = (await ctx.db.get("certificates", head.latestId!))!;
    const fields = {
      ...previous,
      version,
      state: "active" as const,
      metadata: {
        ...previous.metadata!,
        cnpj,
        fingerprint: String(version).repeat(64),
        notAfter: Date.now() + 365 * 86_400_000,
      },
    };
    const id = version === 1 ? _id : await ctx.db.insert("certificates", fields);
    const envelope = encryptCertificate(
      KEYRING,
      { organizationId, companyId, id, version },
      material.pfx,
      material.password,
    );
    await ctx.db.patch("certificates", id, { ...fields, envelope });
    if (version > 1) await ctx.db.patch("certificates", _id, { state: "replaced" });
    await ctx.db.patch("certificateHeads", head._id, {
      activeId: id,
      latestId: id,
      nextVersion: version + 1,
    });
    return id;
  });
}

export type Options = {
  /** The stream belongs to an integration, as one started by the API. */
  integration?: boolean;
  /** The current terms are already accepted by the owner. */
  accepted?: boolean;
  summary?: Uint8Array | string;
};
/** A released company, its A1 and one summary received by its own production capture. */
export async function awarenessFixture(options: Options = {}) {
  vi.setSystemTime(NOW);
  const base = await siteFixture();
  vi.stubEnv("FNFE_MANIFEST_FISCAL", "enabled");
  await installA1(base);
  const { t, scope } = base;
  const owner = await person(t, scope.organizationId, "owner");
  const company = {
    organizationId: scope.organizationId,
    companyId: scope.companyId,
    environment: "production" as const,
  };
  if (options.integration) await base.command("production", "activate");
  else await owner.mutation(api.captures.activate, company);
  const sync = await t.run(async (ctx) =>
    (await ctx.db.query("operations").collect()).findLast(
      (op) => op.task.name === "connections.sync",
    )!,
  );
  await respond(
    base,
    await base.claim(sync._id),
    distributionXml({
      environment: "1",
      last: 1,
      max: 1,
      envelopes: [{ nsu: 1, xml: options.summary ?? corpus("summary-authorized") }],
    }),
  );
  await processDocuments(base);
  const { document, ownerUser } = await t.run(async (ctx) => ({
    document: (await ctx.db.query("fiscalDocuments").collect()).at(-1)!,
    ownerUser: (await ctx.db.get("memberships", owner.membershipId))!.authUserId,
  }));
  const note = { ...company, documentId: document._id as string };
  if (options.accepted ?? true)
    await owner.mutation(api.manifestations.acceptTerms, {
      ...note,
      terms: MANIFEST_TERMS_VERSION,
    });
  return { ...base, owner, ownerUser, company, document, note };
}
export type Awareness = Awaited<ReturnType<typeof awarenessFixture>>;

export const operation = (f: Pick<Base, "t">, id: Id<"operations">) =>
  f.t.run(async (ctx) => (await ctx.db.get("operations", id))!);
/** The operation's next attempt through the real worker, at its own time. */
export async function runOnce(f: Pick<Base, "t">, id: Id<"operations">) {
  const op = await operation(f, id);
  vi.setSystemTime(Math.max(Date.now(), op.nextAttemptAt));
  await f.t.action(internal.operationWorker.run, { operationId: id, generation: op.generation });
  return operation(f, id);
}
/** Runs until the operation ends, at most `limit` attempts. */
export async function runToEnd(f: Pick<Base, "t">, id: Id<"operations">, limit = 60) {
  let op = await operation(f, id);
  for (let i = 0; i < limit && !["succeeded", "failed", "paused"].includes(op.state); i++)
    op = await runOnce(f, id);
  return op;
}
/**
 * Runs the processing of every document the capture admitted, as the import pool does, then the
 * scheduled reconstruction of each note's fiscal status.
 */
export async function processDocuments(f: Pick<Base, "t">) {
  const ops = await f.t.run((ctx) => ctx.db.query("operations").collect());
  for (const op of ops)
    if (op.task.name === "documents.capture" && op.state === "queued") await runOnce(f, op._id);
  const pending = () =>
    f.t.run(async (ctx) =>
      (await ctx.db.query("fiscalDocuments").collect()).some((d) => d.projectionState !== "ready"),
    );
  for (let i = 0; i < 40 && (await pending()); i++) await settle(f);
}
/** Runs what is scheduled for now. */
export async function settle(f: Pick<Base, "t">) {
  vi.advanceTimersByTime(1);
  await f.t.finishInProgressScheduledFunctions();
}

/** The owner on a fresh login: sessions last an hour and these tests move days. */
export const manager = (f: Awareness) => loginAgain(f.t, f.ownerUser);
/** "Dar ciência", "Conferir resultado" and the note's page, by the owner. */
export const ask = async (f: Awareness) =>
  (await (await manager(f)).mutation(api.manifestations.request, f.note)).operationId!;
export const check = async (f: Awareness) =>
  (await manager(f)).mutation(api.manifestations.check, f.note);
export const look = async (f: Awareness) =>
  (await manager(f)).query(api.manifestations.get, f.note);

export const sendsOfNote = (f: Pick<Base, "t">) =>
  f.t.run((ctx) => ctx.db.query("nfeManifestationSends").collect());
/** The outcome read from the sends, as the server and the console derive it. */
export const outcome = async (f: Pick<Base, "t">) => outcomeOf(await sendsOfNote(f));
export const rowOf = (f: Pick<Base, "t">) =>
  f.t.run(async (ctx) => (await ctx.db.query("nfeManifestations").collect())[0]!);
/** The vault's audit of the awareness, in order. */
export const uses = async (f: Pick<Base, "t">) =>
  (await f.t.run((ctx) => ctx.db.query("certificateAudit").collect()))
    .filter((row) => row.action === "manifest-production")
    .map((row) => row.result);
export const code = (promise: Promise<unknown>) =>
  promise.then(
    () => "OK",
    (error: { data?: { code?: string } }) => error.data?.code ?? "ERROR",
  );
