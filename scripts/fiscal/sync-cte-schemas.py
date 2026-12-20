"""Pin the official CT-e XSD archives; preserve bytes and generate the offline runtime catalogs.

Two archives, two catalogs: the CT-e 4.00 layout (`schemas/cte`, `src/cte/schemas.json`) and the
DF-e distribution service of the CT-e actors (`schemas/cte-distribution`,
`src/cte-distribution/schemas.json`, #688). Separate catalogs keep the CT-e `catalogSha256` that
imported documents record from moving with the distribution messages.

Run with --download to fetch the pinned archives into .ci-results/cte-sources. No application or
runtime path downloads schemas. The decision on each package of the CT-e portal and the dated
survey are in docs/plataforma/CTE-SCHEMAS.md. The catalog is separate from the NF-e one, so the
NF-e `catalogSha256` (and the situation rule that compares catalogs) does not move with it.
"""
from pathlib import Path
from zipfile import ZipFile
from io import BytesIO
from http.cookiejar import CookieJar
from urllib.parse import quote
import hashlib
import json
import re
import sys
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / ".ci-results/cte-sources"
DEST = ROOT / "packages/fiscal-nfe/schemas/cte"
SRC = ROOT / "packages/fiscal-nfe/src/cte"
RETRIEVED_AT = "2026-12-10"
PACKAGE = "cte-4.00-nt2026005"
CODE = "jLXuXo1j17A="
PINNED = "9e0610eacbe5d83d61fead11582c3d33a70ce204db9465221b1de6832992424c"
FOLDER = "PL_CTe_400_NT2026.005 RTC SN_1.00/"
# Only what the parser reads: the CT-e and CT-e OS layouts with their modals, and the event
# envelope with the details of the accepted types. GTV-e, CT-e simplificado, the web service
# messages and the other event details stay out (docs/plataforma/CTE-SCHEMAS.md).
FILES = [
    "cte_v4.00.xsd", "procCTe_v4.00.xsd", "cteOS_v4.00.xsd", "procCTeOS_v4.00.xsd",
    "cteTiposBasico_v4.00.xsd", "tiposGeralCTe_v4.00.xsd", "DFeTiposBasicos_v1.00.xsd",
    "xmldsig-core-schema_v1.01.xsd",
    "cteModalRodoviario_v4.00.xsd", "cteModalRodoviarioOS_v4.00.xsd", "cteModalAereo_v4.00.xsd",
    "cteModalAquaviario_v4.00.xsd", "cteModalFerroviario_v4.00.xsd",
    "cteModalDutoviario_v4.00.xsd", "cteMultiModal_v4.00.xsd",
    "eventoCTe_v4.00.xsd", "procEventoCTe_v4.00.xsd", "eventoCTeTiposBasico_v4.00.xsd",
    "evCancCTe_v4.00.xsd", "evCCeCTe_v4.00.xsd", "evPrestDesacordo_v4.00.xsd",
    "evCancPrestDesacordo_v4.00.xsd",
]
SCHEMA = "{http://www.w3.org/2001/XMLSchema}"
# Distribution of DF-e of interest to the CT-e actors (NT 2015.002, listed as v1.05 on the portal;
# the PDF cover says 1.04), read on 2026-12-11:
# request, answer and their types. The XMLDSig copy in the archive is not included by them.
DIST_DEST = ROOT / "packages/fiscal-nfe/schemas/cte-distribution"
DIST_SRC = ROOT / "packages/fiscal-nfe/src/cte-distribution"
DIST_RETRIEVED_AT = "2026-12-11"
DIST_PACKAGE = "cte-distribution-1.00"
DIST_CODE = "l6I2ehbBicE="
DIST_PINNED = "f546a5792e2b70af28a825a944a34e0e91a78722d014be021d86318217f3b7b6"
DIST_FOLDER = "PL_CTeDistDFe_100/"
DIST_FILES = ["distDFeInt_v1.00.xsd", "retDistDFeInt_v1.00.xsd", "tiposDistDFe_v1.00.xsd"]
# The XMLDSig note only where the catalog includes the XMLDSig schema (the layout package).
def redistribution(xmldsig):
    return {"license": "not-explicitly-stated",
            "source": "Official CT-e portal archive (state finance secretariats and Receita Federal)",
            **({"xmldsig": "W3C Software Notice and License 19980720, full text in LICENSING.md"} if xmldsig else {}),
            "decision": "Redistributed unmodified under the 2026-10-20 maintainer decision for official schemas; see LICENSING.md"}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def scale_of(type_name):
    """Scale of a decimal XSD type. Only the reviewed spellings pass: `TDec_IIFF` and
    `TDecIIFF`, optionally with `RTC` or `Opc`, and the 2-to-4 rate `TDec_0302_04RTC`. Any other
    decimal type (a range such as `TDec_0302_0303`) stops the generation."""
    if re.fullmatch(r"TDec_0302_04RTC", type_name):
        return 4
    match = re.fullmatch(r"TDec_?\d{2}(\d{2})(?:RTC|Opc)?", type_name)
    if not match:
        raise ValueError("Unreviewed decimal type " + type_name)
    return int(match[1])


def decimal_fields(catalog):
    """Decimal policy of the CT-e and CT-e OS layouts: every TDec field under vPrest and imp,
    keyed by its path from infCte. Both layouts share the paths, and a path declared with two
    scales stops the generation."""
    import xml.etree.ElementTree as ET
    roots = [ET.fromstring(catalog[f"{PACKAGE}/{name}"]) for name in
             ("cteTiposBasico_v4.00.xsd", "DFeTiposBasicos_v1.00.xsd", "tiposGeralCTe_v4.00.xsd")]
    complex_types = {n.get("name"): n for root in roots for n in root.findall(SCHEMA + "complexType")}
    result = {}

    def walk(node, path, stack=()):
        for item in node:
            kind = item.tag.removeprefix(SCHEMA)
            if kind == "element":
                name, type_name = item.get("name"), item.get("type", "").split(":")[-1]
                if not name:
                    continue
                field = path + "." + name
                if type_name.startswith("TDec"):
                    entry = {"scale": scale_of(type_name), "xsdType": type_name}
                    if result.get(field, entry)["scale"] != entry["scale"]:
                        raise ValueError("Two scales for " + field)
                    result[field] = entry
                if type_name in complex_types and type_name not in stack:
                    walk(complex_types[type_name], field, stack + (type_name,))
                walk(item, field, stack)
            elif kind not in ("annotation", "simpleType", "attribute"):
                walk(item, path, stack)

    for layout in ("TCTe", "TCTeOS"):
        info = next(n for n in complex_types[layout].iter(SCHEMA + "element") if n.get("name") == "infCte")
        for node in info.iter(SCHEMA + "element"):
            if node.get("name") in ("vPrest", "imp"):
                walk(node, node.get("name"))
    if "imp.IBSCBS.gIBSCBS.vIBS" not in result or "vPrest.vTPrest" not in result:
        raise ValueError("Decimal policy without the IBS/CBS group or the service value")
    return dict(sorted(result.items()))


def pin(package, code, pinned, folder, names, dest, retrieved_at, rights):
    """Fetch (with --download) or read the cached archive, refuse another hash, write each XSD
    unmodified with its manifest, and return the runtime catalog."""
    (dest / package).mkdir(parents=True, exist_ok=True)
    url = "https://www.cte.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=" + quote(code, safe="")
    path = CACHE / (package + ".zip")
    if "--download" in sys.argv:
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with opener.open(request, timeout=60) as response:
            path.write_bytes(response.read())
    data = path.read_bytes()
    if sha(data) != pinned:
        raise ValueError("Archive differs from reviewed pin: " + package)
    archive = ZipFile(BytesIO(data))
    catalog, files = {}, []
    for name in names:
        entry = folder + name
        raw = archive.read(entry)
        encoding = re.search(br'encoding=["\x27]([^"\x27]+)', raw[:150])
        declared = encoding[1].decode() if encoding else "utf-8-sig"
        xml = raw.decode(declared)
        xml = re.sub(r'encoding=["\x27][^"\x27]+["\x27]', 'encoding="UTF-8"', xml, count=1)
        relative = package + "/" + name
        (dest / relative).write_bytes(raw)
        catalog[relative] = xml
        files.append({"path": relative, "sourceArchive": package, "archivePath": entry,
                      "sha256": sha(raw), "declaredEncoding": declared, "decodedEncoding": declared,
                      "runtimeUtf8Sha256": sha(xml.encode())})
    manifest = {"version": 1, "retrievedAt": retrieved_at,
                "sources": [{"id": package, "source": url, "archiveSha256": pinned, "nested": None}],
                "files": files, "redistribution": rights}
    (dest / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    return catalog, files


def write_catalog(src, catalog):
    src.mkdir(parents=True, exist_ok=True)
    (src / "schemas.json").write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    catalog, files = pin(PACKAGE, CODE, PINNED, FOLDER, FILES, DEST, RETRIEVED_AT,
                          redistribution(True))
    write_catalog(SRC, catalog)
    policy = {"catalogSha256": sha(json.dumps(catalog, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()),
              "decimalFields": decimal_fields(catalog)}
    (SRC / "schema-policy.json").write_text(json.dumps(policy, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"Pinned {len(files)} CT-e XSDs from {PACKAGE}")
    catalog, files = pin(DIST_PACKAGE, DIST_CODE, DIST_PINNED, DIST_FOLDER, DIST_FILES, DIST_DEST,
                         DIST_RETRIEVED_AT, redistribution(False))
    write_catalog(DIST_SRC, catalog)
    print(f"Pinned {len(files)} CT-e distribution XSDs from {DIST_PACKAGE}")


if __name__ == "__main__":
    main()
