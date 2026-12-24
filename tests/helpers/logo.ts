import { createCanvas, loadImage } from "@napi-rs/canvas";
import { inspectPdf } from "./pdf";

/**
 * Logomarca sintética do DANFE (#1129): uma imagem vermelha de cor única, codificada pelo canvas.
 * Nada mais no DANFE é vermelho, então os pixels vermelhos da folha são a logo.
 */
export function solidLogo(format: "png" | "jpeg", width: number, height: number) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ff0000";
  ctx.fillRect(0, 0, width, height);
  return new Uint8Array(
    format === "png" ? canvas.toBuffer("image/png") : canvas.toBuffer("image/jpeg"),
  );
}

/** Pixels vermelhos de cada folha do PDF rasterizado. */
export async function redPixels(bytes: Uint8Array) {
  const pages = await inspectPdf(bytes);
  return Promise.all(
    pages.map(async (page) => {
      const image = await loadImage(page.png);
      const canvas = createCanvas(image.width, image.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, image.width, image.height);
      let red = 0;
      for (let i = 0; i < data.length; i += 4)
        if (data[i]! > 200 && data[i + 1]! < 60 && data[i + 2]! < 60) red++;
      return red;
    }),
  );
}
