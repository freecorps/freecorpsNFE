"""Pin the official CT-e XSD archive; preserve bytes and generate an offline runtime catalog.

Run with --download to fetch the pinned archive into .ci-results/cte-sources. No application or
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


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    (DEST / PACKAGE).mkdir(parents=True, exist_ok=True)
    url = "https://www.cte.fazenda.gov.br/portal/exibirArquivo.aspx?conteudo=" + quote(CODE, safe="")
    path = CACHE / (PACKAGE + ".zip")
    if "--download" in sys.argv:
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with opener.open(request, timeout=60) as response:
            path.write_bytes(response.read())
    data = path.read_bytes()
    if sha(data) != PINNED:
        raise ValueError("Archive differs from reviewed pin: " + PACKAGE)
    archive = ZipFile(BytesIO(data))
    catalog, files = {}, []
    for name in FILES:
        entry = FOLDER + name
        raw = archive.read(entry)
        encoding = re.search(br'encoding=["\x27]([^"\x27]+)', raw[:150])
        declared = encoding[1].decode() if encoding else "utf-8-sig"
        xml = raw.decode(declared)
        xml = re.sub(r'encoding=["\x27][^"\x27]+["\x27]', 'encoding="UTF-8"', xml, count=1)
        relative = PACKAGE + "/" + name
        (DEST / relative).write_bytes(raw)
        catalog[relative] = xml
        files.append({"path": relative, "sourceArchive": PACKAGE, "archivePath": entry,
                      "sha256": sha(raw), "declaredEncoding": declared, "decodedEncoding": declared,
                      "runtimeUtf8Sha256": sha(xml.encode())})
    manifest = {"version": 1, "retrievedAt": RETRIEVED_AT,
                "sources": [{"id": PACKAGE, "source": url, "archiveSha256": PINNED, "nested": None}],
                "files": files,
                "redistribution": {"license": "not-explicitly-stated",
                                   "source": "Official CT-e portal archive (state finance secretariats and Receita Federal)",
                                   "xmldsig": "W3C Software Notice and License 19980720, full text in LICENSING.md",
                                   "decision": "Redistributed unmodified under the 2026-10-20 maintainer decision for official schemas; see LICENSING.md"}}
    (DEST / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    SRC.mkdir(parents=True, exist_ok=True)
    (SRC / "schemas.json").write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    policy = {"catalogSha256": sha(json.dumps(catalog, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()),
              "decimalFields": decimal_fields(catalog)}
    (SRC / "schema-policy.json").write_text(json.dumps(policy, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"Pinned {len(files)} CT-e XSDs from {PACKAGE}")


if __name__ == "__main__":
    main()
