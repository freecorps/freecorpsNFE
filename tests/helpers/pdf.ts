import path from "node:path";
import { createRequire } from "node:module";
import { createCanvas } from "@napi-rs/canvas";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import jsQR from "jsqr";

type PdfPage = Awaited<ReturnType<Awaited<ReturnType<typeof getDocument>["promise"]>["getPage"]>>;

/** Abre o PDF final com outro motor (pdf.js), lê cada página com `read` e libera o documento. */
async function eachPage<T>(bytes: Uint8Array, read: (page: PdfPage) => Promise<T>) {
  const require = createRequire(import.meta.url);
  const loading = getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl:
      path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts") + "/",
  });
  const pdf = await loading.promise;
  const pages: T[] = [];
  try {
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      pages.push(await read(page));
      page.cleanup();
    }
  } finally {
    await loading.destroy();
  }
  return pages;
}

async function textOf(page: PdfPage) {
  const content = await page.getTextContent();
  const items = content.items.filter((item) => "str" in item);
  const [x0, y0, x1, y1] = page.view;
  return {
    text: items.map((item) => item.str).join(" "),
    /** Caixa de cada texto em pontos do PDF: origem na linha de base, altura igual ao corpo. */
    boxes: items.map((item) => ({
      str: item.str,
      x: item.transform[4],
      y: item.transform[5],
      width: item.width,
      height: item.height,
    })),
    outside: items
      .filter(
        (item) =>
          item.transform[4] < x0! ||
          item.transform[4] + item.width > x1! ||
          item.transform[5] < y0! ||
          item.transform[5] + item.height > y1!,
      )
      .map((item) => item.str),
  };
}

/**
 * Lê só o texto do PDF final com outro motor, sem rasterizar a página nem procurar o QR: para
 * os testes que não conferem o QR impresso nem a imagem (#64).
 */
export function readPdfText(bytes: Uint8Array) {
  return eachPage(bytes, textOf);
}

/** Lê texto e rasteriza o PDF final com outro motor, inclusive o QR impresso. */
export function inspectPdf(bytes: Uint8Array) {
  return eachPage(bytes, async (page) => {
    const text = await textOf(page);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const decoded = jsQR(pixels.data, pixels.width, pixels.height);
    return {
      ...text,
      qr: decoded?.data ?? null,
      // Codificar o PNG custa mais que rasterizar; só quem o lê paga.
      get png() {
        return canvas.toBuffer("image/png");
      },
    };
  });
}
