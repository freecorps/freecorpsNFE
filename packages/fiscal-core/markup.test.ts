import { describe, expect, it } from "vite-plus/test";
import { scanMarkup } from "./src/index";

const limits = { depth: 2, nodes: 3 };

describe("scanMarkup", () => {
  it("counts depth and elements of well-formed markup", () => {
    expect(scanMarkup(`<?xml version="1.0"?><a x='>' y="/>"><b/><c></c></a>`, limits)).toBeNull();
    expect(scanMarkup("<a><b><c/></b></a>", limits)).toBeNull();
    expect(scanMarkup("<a><b><c></c></b></a>", limits)).toBe("limit");
    expect(scanMarkup("<a><b/><b/><b/></a>", limits)).toBe("limit");
  });
  it("ignores tags and declarations inside comments, CDATA, attributes and instructions", () => {
    const hidden = "<!DOCTYPE a><a><a><a>";
    const xml = `<r x="${hidden}"><!--${hidden}<![CDATA[--><![CDATA[${hidden}<!--]]><?p ${hidden}?><x/></r>`;
    expect(scanMarkup(xml, limits)).toBeNull();
    expect(scanMarkup("<r><a><a><a></r>", limits)).toBe("limit");
  });
  it.each(["<!DOCTYPE a><a/>", '<!DOCTYPE a [<!ENTITY e "x">]><a/>', "<a><!ELEMENT b ANY></a>"])(
    "reports %s as a declaration",
    (xml) => {
      expect(scanMarkup(xml, limits)).toBe("declaration");
    },
  );
  it("reports an instruction other than the XML declaration only when asked", () => {
    const strict = { ...limits, refuseInstructions: true };
    expect(scanMarkup("<a><?p?></a>", limits)).toBeNull();
    expect(scanMarkup("<a><?p?></a>", strict)).toBe("instruction");
    expect(scanMarkup('<?xml version="1.0"?><a><!--<?p?>--></a>', strict)).toBeNull();
  });
  it.each([
    ["an unclosed comment", "<a><!-- </a>"],
    ["an unclosed attribute value", '<a x="1></a>'],
  ])("reports %s as malformed", (_label, xml) => {
    expect(scanMarkup(xml, limits)).toBe("malformed");
  });
});
