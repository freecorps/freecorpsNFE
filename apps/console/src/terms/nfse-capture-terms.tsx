import type { ReactNode } from "react";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import {
  NFSE_CAPTURE_TERMS_ARCHIVE,
  NFSE_CAPTURE_TERMS_VERSION,
} from "../../../../platform/convex/lib/nfseCaptureTerms";
import { formatIsoDate } from "../lib/format";
import { Notice } from "../lib/route-errors";
import { ArchivedTerms, useReturnAddress } from "./capture-terms";

/**
 * The terms of the NFS-e capture as archived (ADR 0018, §6): `docs/termos/arquivo/<version>.md` is
 * the only copy of each text, and the console shows those bytes. The server records the version
 * and the SHA-256 of its file; `terms-of-use.test.tsx` fails if a file and its hash part ways.
 */
const files = import.meta.glob<string>("../../../../docs/termos/arquivo/captura-nfse-*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
export const archivedNfseCaptureTerms: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(files).map(([path, text]) => [path.slice(path.lastIndexOf("/") + 1, -3), text]),
);
export const nfseCaptureTermsDate = (version: string) =>
  formatIsoDate(NFSE_CAPTURE_TERMS_ARCHIVE[version]?.since);

/** Link to the archived text of a version, which brings the person back to this page. */
export function NfseCaptureTermsLink({
  version,
  children,
}: {
  version: string;
  children: ReactNode;
}) {
  const here = useReturnAddress();
  return (
    <Link
      className="ui-link"
      to="/termos/captura-nfse/$version"
      params={{ version }}
      search={here ? { voltar: here } : {}}
    >
      {children}
    </Link>
  );
}

/** `/termos/captura-nfse/<version>`, behind the login, as the capture's terms. */
export function NfseCaptureTermsPage() {
  const { version } = useParams({ from: "/authenticated/termos/captura-nfse/$version" });
  const { voltar } = useSearch({ from: "/authenticated/termos/captura-nfse/$version" });
  const text = archivedNfseCaptureTerms[version],
    archived = NFSE_CAPTURE_TERMS_ARCHIVE[version];
  if (text === undefined || archived === undefined)
    return (
      <Notice
        title="Versão dos termos não encontrada"
        action={
          NFSE_CAPTURE_TERMS_VERSION ? (
            <NfseCaptureTermsLink version={NFSE_CAPTURE_TERMS_VERSION}>
              Ler os termos em vigor
            </NfseCaptureTermsLink>
          ) : null
        }
      >
        Confira o endereço.
      </Notice>
    );
  return (
    <ArchivedTerms
      title="Termos da captura de NFS-e"
      description={`Termos de ${nfseCaptureTermsDate(version)}, como o painel os mostra a quem ativa a captura de NFS-e de uma empresa.`}
      standing={
        version === NFSE_CAPTURE_TERMS_VERSION
          ? "Em vigor para novas ativações"
          : "Substituída; vale para as ativações feitas antes"
      }
      version={version}
      sha256={archived.sha256}
      text={text}
      back={voltar}
    />
  );
}
