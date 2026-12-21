import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  canonicalEntries,
  parseReferencePayload,
} from "../../platform/convex/lib/referenceDataset";
import { sha256Hex } from "../../platform/convex/lib/sha256";
import type {
  ReferenceDataset,
  ReferenceEntry,
  ReferenceManifest,
} from "../../packages/contracts/src/references";
import { municipalitySource, ncmSource } from "../../packages/contracts/src/references";
import { cfopSourceVersion, parseCfopSheet } from "../lib/cfop-sheet";
import {
  parseClassTribSheet,
  parseCredPresSheet,
  parseCstSheet,
  rtcSourceVersion,
} from "../lib/rtc-sheets";
import { portalFetch } from "../lib/nfe-portal-tls.mjs";
import { readWorkbook } from "../lib/xlsx";

const output = process.argv[2] ?? ".reference-data";
const sources = {
  municipalities: {
    url: "https://servicodados.ibge.gov.br/api/v1/localidades/municipios",
    termsUrl: "https://servicodados.ibge.gov.br/api/docs/localidades",
    name: "IBGE / API de localidades",
  },
  ncm: {
    url: "https://portalunico.siscomex.gov.br/classif/api/publico/nomenclatura/download/json",
    termsUrl:
      "https://www.gov.br/receitafederal/pt-br/assuntos/aduana-e-comercio-exterior/classificacao-fiscal-de-mercadorias/download-ncm-nomenclatura-comum-do-mercosul",
    name: "Receita Federal / Siscomex Classif",
  },
  // The portal gives each publication of the sheet its own `conteudo`; a new IT version means
  // updating this link from the "Diversos" list, and the file name is checked below.
  cfop: {
    url: "https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=74KmX8poGpM=",
    termsUrl:
      "https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=%2FNJarYc9nus%3D",
    name: "Portal Nacional da NF-e / Tabela de CFOP",
  },
  // IT 2025.002: one workbook brings the CST table and the cClassTrib table; cCredPres has its
  // own. Like the CFOP, each publication has its own link, and the file name is checked.
  cclasstrib: {
    url: "https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=Lt6DZCZap0g=",
    termsUrl:
      "https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=%2FNJarYc9nus%3D",
    name: "Portal Nacional da NF-e / Tabela de cClassTrib e CST do IBS e da CBS",
  },
  ccredpres: {
    url: "https://www.nfe.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=2fJ9V18v0U8=",
    termsUrl:
      "https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=%2FNJarYc9nus%3D",
    name: "Portal Nacional da NF-e / Tabela de cCredPres do IBS e da CBS",
  },
};
/**
 * The NF-e portal answers the first request with a redirect to itself that sets a session cookie;
 * fetch's own redirect loop drops the cookie and never ends. Redirects stay on the source host.
 */
async function download(url: string) {
  let cookie = "",
    current = url;
  for (let hop = 0; hop < 5; hop++) {
    const response = await portalFetch(current, {
      redirect: "manual",
      headers: cookie ? { cookie } : {},
      signal: AbortSignal.timeout(30000),
    });
    const set = response.headers.getSetCookie().map((c) => c.split(";")[0]);
    if (set.length) cookie = [cookie, ...set].filter(Boolean).join("; ");
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) return response;
    const next = new URL(location, current);
    if (next.hostname !== new URL(url).hostname || next.protocol !== "https:")
      throw new Error("Fonte redirecionou para outra origem.");
    current = next.href;
  }
  throw new Error("Fonte redirecionou demais.");
}
function brDate(value: string) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) throw new Error("Formato de data da fonte mudou.");
  return `${match[3]}-${match[2]}-${match[1]}`;
}
const terms =
  "Fonte pública oficial para consulta. Acesso público não é licença de redistribuição. Manter payload fora do repositório e dos pacotes até obter permissão de redistribuição e concluir a revisão de licenças. Preservar atribuição e URL da fonte. Não inclui NESH nem cálculo tributário. A referência não escolhe o código de uma operação nem o enquadramento tributário.";
function attachmentName(response: Response) {
  const disposition = response.headers.get("content-disposition") ?? "";
  return decodeURIComponent(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1] ?? "");
}
interface Table {
  dataset: ReferenceDataset;
  entries: ReferenceEntry[];
  sourceVersion: string;
  parent?: ReferenceManifest["parent"];
}
await mkdir(output, { recursive: true });
for (const [name, source] of Object.entries(sources)) {
  const response = await download(source.url);
  if (!response.ok) throw new Error(`Fonte ${name}: HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > 12_000_000) throw new Error("Fonte excede o limite de tamanho.");
  const json = (): unknown => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const retrievedAt = new Date().toISOString(),
    asOf = retrievedAt.slice(0, 10);
  const sourceSha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const xlsx = name === "cfop" || name === "cclasstrib" || name === "ccredpres";
  // One source may give more than one table; the CST comes before the cClassTrib that names it.
  const tables: Table[] = [];
  if (name === "cfop") {
    tables.push({
      dataset: "cfop",
      entries: parseCfopSheet(bytes),
      sourceVersion: cfopSourceVersion(attachmentName(response)),
    });
  } else if (name === "cclasstrib") {
    const sourceVersion = rtcSourceVersion(attachmentName(response), "cClassTrib");
    const book = readWorkbook(bytes);
    const cst = parseCstSheet(book),
      classes = parseClassTribSheet(book);
    // Relation declared by the IT: every cClassTrib belongs to a CST of the same collection.
    const known = new Set(cst.map((r) => r.code));
    const orphan = classes.find(
      (r) => r.details?.kind === "cclasstrib" && !known.has(r.details.cst),
    );
    if (orphan) throw new Error(`cClassTrib ${orphan.code} com CST ausente da mesma planilha.`);
    tables.push({ dataset: "cst-ibs-cbs", entries: cst, sourceVersion });
    tables.push({ dataset: "cclasstrib", entries: classes, sourceVersion });
  } else if (name === "ccredpres") {
    tables.push({
      dataset: "ccredpres",
      entries: parseCredPresSheet(readWorkbook(bytes)),
      sourceVersion: rtcSourceVersion(attachmentName(response), "cCredPres"),
    });
  } else if (name === "municipalities") {
    const rows = municipalitySource.parse(json());
    tables.push({
      dataset: "municipalities",
      entries: rows.map((r) => ({
        code: String(r.id),
        description: r.nome,
        state:
          r.microrregiao?.mesorregiao.UF.sigla ??
          r["regiao-imediata"]["regiao-intermediaria"].UF.sigla,
        validFrom: null,
        validTo: null,
      })),
      sourceVersion: `Snapshot coletado em ${asOf}; fonte sem identificador de versão`,
    });
  } else {
    const data = ncmSource.parse(json());
    tables.push({
      dataset: "ncm",
      entries: data.Nomenclaturas.filter((r) => /^\d{4}\.\d{2}\.\d{2}$/.test(r.Codigo)).map(
        (r) => ({
          code: r.Codigo.replaceAll(".", ""),
          description: r.Descricao.trim(),
          state: null,
          validFrom: brDate(r.Data_Inicio),
          validTo: r.Data_Fim === "31/12/9999" ? null : brDate(r.Data_Fim),
        }),
      ),
      sourceVersion: data.Data_Ultima_Atualizacao_NCM,
    });
  }
  const versions = new Map<ReferenceDataset, string>();
  for (const table of tables) {
    const { dataset, entries } = table;
    entries.sort((a, b) => a.code.localeCompare(b.code));
    const contentSha256 = await sha256Hex(canonicalEntries(entries));
    const parentVersion = dataset === "cclasstrib" ? versions.get("cst-ibs-cbs") : undefined;
    const manifest: ReferenceManifest = {
      dataset,
      version: `${asOf}-${contentSha256.slice(0, 16)}`,
      source: source.name,
      sourceUrl: source.url,
      sourceVersion: table.sourceVersion,
      retrievedAt,
      asOf,
      // The public NCM download is explicitly a current snapshot, not the historical Classif
      // database; the portal's sheets, too, list only the codes in force at their publication.
      coverage: "snapshot",
      count: entries.length,
      sourceSha256,
      contentSha256,
      termsUrl: source.termsUrl,
      redistribution: "review-required",
      terms,
      ...(parentVersion
        ? { parent: { dataset: "cst-ibs-cbs" as const, version: parentVersion } }
        : {}),
    };
    versions.set(dataset, manifest.version);
    const payload = JSON.stringify({ manifest, entries }, null, 2) + "\n";
    await parseReferencePayload(payload);
    await writeFile(join(output, `${dataset}.source.${xlsx ? "xlsx" : "json"}`), bytes);
    await writeFile(join(output, `${dataset}.json`), payload, "utf8");
    await writeFile(
      join(output, `${dataset}.manifest.json`),
      JSON.stringify(manifest, null, 2) + "\n",
      "utf8",
    );
    console.log(`${dataset}: ${entries.length} registros, ${manifest.version}`);
  }
}
