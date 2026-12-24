import type { ReactNode } from "react";
import { Button, Callout } from "../ui";

/**
 * A fiscal release under the general cut (#1132): Freecorps stopped that path for every company,
 * and only what is recorded for this one can change. A release still recorded comes back when the
 * cut ends, so the manager withdraws it here; turning on stays refused by the server. The three
 * releases show the same notice, apart from the block of one company, which support lifts.
 */
export function ReleaseCut({
  subject,
  effect,
  recorded,
  canManage,
  onDisable,
  children,
}: {
  /** What was cut, as in "Desativar <subject>". */
  subject: string;
  /** What stopped and what stays, in the words of each release. */
  effect: ReactNode;
  /** The company's release is still recorded as on. */
  recorded: boolean;
  canManage: boolean;
  onDisable: () => void;
  /** The confirmation of "Desativar". */
  children?: ReactNode;
}) {
  const name = subject[0]!.toLocaleUpperCase("pt-BR") + subject.slice(1);
  return (
    <>
      <Callout
        tone="warning"
        title={`${name} interrompida neste site`}
        actions={
          recorded && canManage ? (
            <Button size="sm" onClick={onDisable}>
              Desativar {subject}
            </Button>
          ) : undefined
        }
      >
        <div className="ui-stack">
          <p>{effect}</p>
          <p>
            {recorded
              ? "A ativação desta empresa continua registrada e volta a valer quando a interrupção terminar."
              : `Nesta empresa, a ${subject} está desativada e não volta sozinha quando a interrupção terminar.`}
            {recorded && canManage ? " Para que ela não volte, desative agora." : null}
          </p>
          {recorded && !canManage ? (
            <p>Somente Proprietário ou Administrador desativa a {subject}.</p>
          ) : null}
        </div>
      </Callout>
      {children}
    </>
  );
}
