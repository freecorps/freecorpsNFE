// Usage: node shots.mjs <base url> <label> <out dir>
import { createRequire } from "node:module";
const { chromium } = createRequire(process.cwd() + "/package.json")("playwright");
import { mkdirSync } from "node:fs";

const [base, label, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const sections = [
  ["produto", "#produto"],
  ["documentos", "#documentos"],
  ["cobertura", "#cobertura"],
  ["garantias", "#garantias"],
  ["planos", "#planos"],
  ["em-construcao", ".later-head"],
  ["comecar", "#comecar"],
  ["replay", ".dev-live"],
];
const browser = await chromium.launch();
for (const width of [1440, 375]) {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
    bypassCSP: true,
    deviceScaleFactor: 1,
  });
  await page.goto(base, { waitUntil: "networkidle" });
  // The fixed header would cover the top of each section in an element capture.
  await page.addStyleTag({ content: "header.top { position: absolute !important; }" });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  console.log(`${label} ${width}px horizontal overflow: ${overflow}`);
  for (const [name, selector] of sections) {
    const el = page.locator(selector).first();
    await el.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    await el.screenshot({ path: `${out}/${label}-${width}-${name}.png` });
  }
  await page.close();
}
await browser.close();
