/**
 * Leitura das páginas de documentação técnica do Portal NFS-e e comparação com o levantamento
 * versionado em packages/fiscal-nfse/schemas/portal-survey.json. Sem rede nem disco: o chamador
 * entrega o JSON e os arquivos já lidos.
 *
 * O HTML das páginas não traz as tabelas de arquivos (o navegador as monta), então a fonte é a API
 * pública do gerenciador de conteúdo do gov.br (`++api++`), com os mesmos blocos da página.
 */

const HOST = "https://www.gov.br";
const SITE = "/nfse/pt-br/";
const FILE = /\.(?:zip|pdf|xlsx?|docx?)$/i;

/** Endereço da API para uma página do portal. */
export const portalApiUrl = (page) => {
  const { origin, pathname } = new URL(page);
  if (origin !== HOST || !pathname.startsWith(SITE)) throw new Error("PORTAL_PAGE_INVALID");
  return `${HOST}/nfse/++api++${pathname.slice("/nfse".length)}`;
};

/** Caminho do arquivo a partir de `/nfse/pt-br/`, sem o sufixo `/@@download/file`; `null` se não é do portal. */
export function portalPath(href) {
  let url;
  try {
    // O editor do portal também grava o caminho sem `/nfse/pt-br`.
    url = new URL(href.startsWith("/biblioteca/") ? SITE + href.slice(1) : href, HOST);
  } catch {
    return null;
  }
  const path = decodeURIComponent(url.pathname).replace(/\/@@.*$/, "");
  return url.origin === HOST && path.startsWith(SITE) && FILE.test(path)
    ? path.slice(SITE.length)
    : null;
}

function* strings(value) {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object")
    for (const inner of Object.values(value)) yield* strings(inner);
}

/** Arquivos que a página aponta hoje, sem repetição, na ordem em que aparecem. */
export function parsePortalPage(json) {
  const { blocks } = JSON.parse(json);
  if (!blocks) throw new Error("PORTAL_BLOCKS_NOT_FOUND");
  const paths = new Set();
  for (const text of strings(blocks))
    for (const href of text.includes("<")
      ? [...text.matchAll(/href="([^"]+)"/g)].map((match) => match[1])
      : [text]) {
      const path = portalPath(href);
      if (path) paths.add(path);
    }
  if (!paths.size) throw new Error("PORTAL_PAGE_EMPTY");
  return [...paths];
}

/**
 * Diferenças entre as páginas e o levantamento, e entre o levantamento e o manifesto. `pages` é a
 * lista de `{ page, paths }`. Lista vazia: nada mudou desde o levantamento.
 */
export function compareNfseSurvey(pages, survey, manifest) {
  const findings = [];
  const known = new Map(survey.pages.map(({ page, files }) => [page, files]));
  for (const { page, paths } of pages) {
    const files = (known.get(page) ?? []).map((file) => file.path);
    for (const path of paths) if (!files.includes(path)) findings.push({ kind: "new", page, path });
    for (const path of files)
      if (!paths.includes(path)) findings.push({ kind: "withdrawn", page, path });
  }
  const surveyed = survey.pages.flatMap(({ files }) => files);
  for (const source of manifest.sources) {
    const path = portalPath(source.source);
    if (!surveyed.some((file) => file.path === path && file.package === source.id))
      findings.push({ kind: "unsurveyed-pin", path, package: source.id });
  }
  return findings;
}

const nameOf = (page) => page.split("/").at(-1);
const messages = {
  new: (f) => `Arquivo novo em ${nameOf(f.page)}: ${f.path}`,
  withdrawn: (f) => `Saiu de ${nameOf(f.page)}: ${f.path}`,
  "unsurveyed-pin": (f) => `Pacote fixado ${f.package} sem decisão no levantamento: ${f.path}`,
  "hash-changed": (f) =>
    `Arquivo do portal mudou para ${f.package}: SHA-256 ${f.actual}, fixado ${f.expected}`,
};
export const describeNfseFinding = (finding) => messages[finding.kind](finding);
