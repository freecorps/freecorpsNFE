import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import { plural } from "../lib/format";
import { useQuery } from "../lib/convex-query";
import { scopeSearch } from "../lib/page-queries";
import type { Organization } from "../organizations/organizations";
import { Button, Callout, Card, ConfirmDialog } from "../ui";
import { Loading, errorText } from "./company-feedback";

type Company = NonNullable<FunctionReturnType<typeof api.companies.get>>;
type Effects = FunctionReturnType<typeof api.companyArchive.effects>;
type Props = { org: Organization; company: Company; contextKey: string };

/** The dialog's button and question, for either command (#1040). */
function Command({
  org,
  company,
  contextKey,
  command,
  description,
  children,
  onDone,
}: Props & {
  command: "archive" | "reactivate";
  description: string;
  children: (effects: Effects) => ReactNode;
  onDone?: (effects: Effects) => void;
}) {
  const [open, setOpen] = useState(false);
  const scope = { organizationId: org.id, companyId: company.id };
  const effects = useQuery(api.companyArchive.effects, open ? { ...scope, contextKey } : "skip");
  const run = useMutation(api.companyArchive[command]);
  const [verb, busy] =
    command === "archive" ? ["Arquivar", "Arquivando…"] : ["Reativar", "Reativando…"];
  return (
    <>
      <Button onClick={() => setOpen(true)}>{verb} empresa</Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`${verb} ${company.name}?`}
        description={description}
        confirmLabel={`${verb} empresa`}
        busyLabel={busy}
        tone={command === "archive" ? "danger" : "primary"}
        // Nobody confirms before reading what is on.
        confirmDisabled={!effects}
        onConfirm={async () => {
          try {
            await run({ ...scope, expectedVersion: company.version });
          } catch (error) {
            return errorText(error);
          }
          onDone?.(effects!);
          return "";
        }}
      >
        {effects ? (
          <div className="ui-stack">{children(effects)}</div>
        ) : (
          <Loading label="Conferindo o que está ligado…" />
        )}
      </ConfirmDialog>
    </>
  );
}
function Group({ title, items }: { title: string; items: ReactNode[] }) {
  return (
    <div>
      <strong>{title}</strong>
      <ul className="ui-help">
        {items.filter(Boolean).map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export function ArchiveCompany(props: Props & { onDone: (on: Effects) => void }) {
  return (
    <Card
      title="Arquivar empresa"
      description="Para uma empresa que você deixou de usar. Ela para de receber operações novas, nada é apagado e dá para reativar depois."
    >
      <Command
        {...props}
        command="archive"
        description="Ela sai das listas e não recebe operações novas até ser reativada."
      >
        {(on) => {
          const automatic =
            on.capture || on.nfseCapture || on.issuance || on.streams + on.monitors > 0;
          return (
            <>
              <Group
                title="O que para"
                items={[
                  "Importações, emissões e consultas novas",
                  on.capture &&
                    "A captura de NF-e em Produção. A ciência já pedida e ainda não enviada não sai e precisa de um novo pedido",
                  on.nfseCapture && "A captura de NFS-e em Produção",
                  on.issuance &&
                    "A emissão de NFS-e em Produção. A nota já pedida e ainda não enviada é recusada e precisa de um novo pedido",
                  on.streams > 0 &&
                    `${on.streams} ${on.capture || on.nfseCapture ? plural(on.streams, "outra captura", "outras capturas") : plural(on.streams, "captura em andamento", "capturas em andamento")}`,
                  on.monitors > 0 &&
                    `${on.monitors} ${plural(on.monitors, "monitor", "monitores")} de operação`,
                ]}
              />
              <Group
                title="O que continua"
                items={[
                  on.issuance || on.capture
                    ? "O resto já aceito termina"
                    : "O que já foi aceito termina",
                  "Consulta, download e exportação do histórico",
                  "Cancelar notas e inutilizar números",
                  on.connections > 0 &&
                    "O registro dos pagamentos do Stripe, sem emitir as notas deles",
                  "A empresa ocupa a mesma vaga no plano",
                ]}
              />
              {automatic || on.connections > 0 ? (
                <Group
                  title="O que não volta sozinho"
                  items={[
                    automatic &&
                      "Ao reativar, tudo o que para aqui fica desligado até alguém ligar de novo.",
                    on.connections > 0 &&
                      "As conexões com o Stripe esperam um Proprietário ou Administrador confirmar cada uma antes de emitir.",
                    on.capture &&
                      "A Receita guarda cada nota por até 90 dias. Uma parada longa pode perder notas, e só o Proprietário aceita essa perda para retomar.",
                    on.capture &&
                      "Uma ciência com resultado incerto só volta a ser conferida com a captura ligada.",
                    on.capture &&
                      "Para passar a captura a outra organização, conclua a transferência antes de arquivar.",
                    (on.capture || on.issuance) &&
                      `Ligar de novo ${on.capture ? "a captura de NF-e" : "a emissão"} revoga as chaves de Produção que ${on.capture ? "incluem esta empresa" : "emitem ou cancelam notas dela"}, mesmo as que atendem outras empresas.`,
                  ]}
                />
              ) : null}
              {on.capture && on.issuance ? (
                <p className="ui-help">
                  Para só parar de emitir e continuar recebendo notas, desligue a emissão em
                  Emissões NFS-e em vez de arquivar.
                </p>
              ) : null}
            </>
          );
        }}
      </Command>
    </Card>
  );
}

/** What waits for a person after reactivating, and where. */
function TurnOn({
  org,
  company,
  off,
  links,
}: Omit<Props, "contextKey"> & { off: Effects; links?: boolean }) {
  const params = { organizationSlug: org.slug };
  const at = (label: string, to: (text: string) => ReactNode) => (links ? to(label) : label);
  const items = [
    (off.capture || off.nfseCapture || off.streams > 0) && (
      <>
        Captura de notas:{" "}
        {at("aba Captura", (text) => (
          <Link
            to="/app/$organizationSlug/companies/$companyId"
            params={{ ...params, companyId: company.id }}
            search={{ aba: "captura" }}
          >
            {text}
          </Link>
        ))}
      </>
    ),
    off.issuance && (
      <>
        Emissão em Produção:{" "}
        {at("Emissões NFS-e", (text) => (
          <Link
            to="/app/$organizationSlug/issuances"
            params={params}
            search={scopeSearch({ companyId: company.id, environment: "production" })}
          >
            {text}
          </Link>
        ))}
      </>
    ),
    off.monitors > 0 && (
      <>
        Monitores:{" "}
        {at("Operação e suporte", (text) => (
          <Link to="/app/$organizationSlug/operations" params={params}>
            {text}
          </Link>
        ))}
      </>
    ),
    off.connections > 0 && (
      <>
        Conexões com o Stripe:{" "}
        {at("Projetos", (text) => (
          <Link
            to="/app/$organizationSlug/developer/$developerSection"
            params={{ ...params, developerSection: "stripe" }}
          >
            {text}
          </Link>
        ))}
        . Elas registram pagamentos e reembolsos, mas só emitem depois que um Proprietário ou
        Administrador salvar cada uma. Aí tente de novo as cobranças em espera.
      </>
    ),
  ];
  return items.some(Boolean) ? (
    <Group title="Falta ligar ou confirmar" items={items} />
  ) : (
    <p className="ui-help">Confira a captura e a emissão antes de voltar a usá-la.</p>
  );
}

export function ReactivateCompany(props: Props & { onDone: (off: Effects) => void }) {
  return (
    <Command
      {...props}
      command="reactivate"
      description="Ela volta às listas e a aceitar operações novas."
    >
      {(off) => <TurnOn {...props} off={off} />}
    </Command>
  );
}

/** The company just came back: says what is left to turn on. */
export function Reactivated(props: Omit<Props, "contextKey"> & { off: Effects }) {
  return (
    <Callout tone="success" title="Empresa reativada" role="status">
      <TurnOn {...props} links />
    </Callout>
  );
}

/** Takes the focus after a command: the button that opened its dialog leaves with the old state. */
export function Arrival({ after, children }: { after?: Effects; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (after) ref.current?.focus();
  }, [after]);
  return (
    <div ref={ref} tabIndex={-1}>
      {children}
    </div>
  );
}
