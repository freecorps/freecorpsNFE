import type { ReactNode } from "react";
import { Link, useParams, useSearch } from "@tanstack/react-router";
import {
  MANIFEST_TERMS_ARCHIVE,
  MANIFEST_TERMS_VERSION,
} from "../../../../platform/convex/lib/manifestationTerms";
import { formatIsoDate } from "../lib/format";
import { Notice } from "../lib/route-errors";
import { ArchivedTerms, useReturnAddress } from "./capture-terms";

/**
 * The terms of the awareness event as archived (#590): `docs/termos/arquivo/<version>.md` is the
 * only copy of each text, and the console shows those bytes. The server records the version and
 * the SHA-256 of its file; `terms-of-use.test.tsx` fails if a file and its hash part ways.
 */
const files = import.meta.glob<string>("../../../../docs/termos/arquivo/ciencia-operacao-*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
export const archivedManifestTerms: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(files).map(([path, text]) => [path.slice(path.lastIndexOf("/") + 1, -3), text]),
);
export const manifestTermsDate = (version: string) =>
  formatIsoDate(MANIFEST_TERMS_ARCHIVE[version]?.since);

/** Link to the archived text of a version, which brings the person back to this page. */
export function ManifestTermsLink({ version, children }: { version: string; children: ReactNode }) {
  const here = useReturnAddress();
  return (
    <Link
      className="ui-link"
      to="/termos/ciencia-operacao/$version"
      params={{ version }}
      search={here ? { voltar: here } : {}}
    >
      {children}
    </Link>
  );
}

/** `/termos/ciencia-operacao/<version>`, behind the login, as the capture's terms. */
export function ManifestTermsPage() {
  const { version } = useParams({ from: "/authenticated/termos/ciencia-operacao/$version" });
  const { voltar } = useSearch({ from: "/authenticated/termos/ciencia-operacao/$version" });
  const text = archivedManifestTerms[version],
    archived = MANIFEST_TERMS_ARCHIVE[version];
  if (text === undefined || archived === undefined)
    return (
      <Notice
        title="Versão dos termos não encontrada"
        action={
          <ManifestTermsLink version={MANIFEST_TERMS_VERSION}>
            Ler os termos em vigor
          </ManifestTermsLink>
        }
      >
        Confira o endereço. Os termos em vigor são os de {manifestTermsDate(MANIFEST_TERMS_VERSION)}
        .
      </Notice>
    );
  return (
    <ArchivedTerms
      title="Termos da Ciência da Operação"
      description={`Termos de ${manifestTermsDate(version)}, como o painel os mostra a quem registra a primeira Ciência da Operação de uma empresa.`}
      standing={
        version === MANIFEST_TERMS_VERSION
          ? "Em vigor para novos pedidos"
          : "Substituída; vale para os pedidos feitos antes"
      }
      version={version}
      sha256={archived.sha256}
      text={text}
      back={voltar}
    />
  );
}
