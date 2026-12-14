import { restartLoops } from "./loops.ts";

// Click the mast, the beam or the building to transmit again: the pulse leaves
// the beacon now and the building answers when it lands.
export function mount(svg: SVGSVGElement, options: { reducedMotion: boolean }): void {
  if (options.reducedMotion) return;
  svg.addEventListener("click", () => {
    restartLoops(svg);
  });
}
