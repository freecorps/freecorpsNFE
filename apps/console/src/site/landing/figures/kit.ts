import { frame, type Point } from "../iso.ts";

// Shared parts for the landing figures: plates and paper. Each figure lives
// in its own module next to this one, with its own CSS (`<name>.css`, scoped
// to `.fig-<name>`) and, when it reacts to input, a `<name>.client.ts`. Paint
// order is the depth sort: list parts back to front.

export { frame, type Point };
export type Figure = { name: string; svg: string; viewBox: string };
export type K = ReturnType<typeof frame>;

// Ground plate: rounded slab, inset hairline and four screws.
export function plate(k: K, x: number, y: number, w: number, d: number, h = 8, r = 10) {
  const screws = [
    [9, 9],
    [w - 9, 9],
    [9, d - 9],
    [w - 9, d - 9],
  ]
    .map(([cx, cy]) => `<circle class="screw" cx="${cx}" cy="${cy}" r="1.6"/>`)
    .join("");
  return (
    k.rbox(x, y, 0, w, d, h, r) +
    k.on(
      k.TOP(x, y, h),
      `<rect class="detail" x="5" y="5" width="${w - 10}" height="${d - 10}" rx="${Math.max(r - 4, 2)}"/>${screws}`,
    )
  );
}

// A stroke that travels along a run of straight legs: a pulse, marching
// dashes, a line drawing itself. stroke-dashoffset would do it, but Chrome
// repaints that on the main thread every frame (#695). Here each leg is a
// frame of its own whose x is the distance along the whole run in hundredths
// (as with pathLength="100") and whose y runs across it. Every leg holds the
// same `inner` markup, which CSS moves with translateX alone, and clips it to
// its own stretch: round where the run ends (`half` is half the stroke, for
// round caps), square at the bends. `inner` is in those hundredths, so stroke
// widths in it are divided by the run's scale (`runScale`).
export function run(id: string, pts: [number, number][], inner: string, half = 0, round = false) {
  const lens = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i]![0], p[1] - pts[i]![1]));
  const s = runScale(pts);
  const h = n(half / s);
  let at = 0;
  return lens
    .map((len, i) => {
      const [ax, ay] = pts[i]!;
      const [bx, by] = pts[i + 1]!;
      const deg = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
      const a = at;
      const b = (at += len / s);
      const first = i === 0;
      const last = i === lens.length - 1;
      // Square ends reach `half` past the bends so the legs meet without a gap.
      const x0 = first && round ? a : a - h;
      const x1 = last && round ? b : b + h;
      const caps = round
        ? (first ? `<circle cx="${n(a)}" cy="0" r="${h}"/>` : "") +
          (last ? `<circle cx="${n(b)}" cy="0" r="${h}"/>` : "")
        : "";
      return (
        `<g transform="translate(${n(ax)} ${n(ay)}) rotate(${n(deg)}) scale(${n(s)}) translate(${n(-a)} 0)">` +
        `<clipPath id="${id}-${i}"><rect x="${n(x0)}" y="-50" width="${n(x1 - x0)}" height="100"/>${caps}</clipPath>` +
        `<g clip-path="url(#${id}-${i})">${inner}</g></g>`
      );
    })
    .join("");
}

// User units per hundredth of the run (see run()).
export function runScale(pts: [number, number][]) {
  let len = 0;
  for (let i = 1; i < pts.length; i++)
    len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  return len / 100;
}

const n = (v: number) => Number(v.toFixed(3));

// A sheet of paper lying on a top plane: printed lines, optional seal or check.
export function paper(
  k: K,
  x: number,
  y: number,
  z: number,
  rot = 0,
  cls = "",
  mark: "" | "seal" | "check" = "",
) {
  const lines = [20, 14, 20, 11]
    .map((end, i) => `<line class="ink" x1="4" y1="${6 + i * 5}" x2="${end}" y2="${6 + i * 5}"/>`)
    .join("");
  const extra =
    mark === "seal"
      ? `<circle class="seal-mark" cx="18" cy="27" r="4.2"/><circle class="seal-ring" cx="18" cy="27" r="2"/>`
      : mark === "check"
        ? `<polyline class="check" points="6,26 10,30 19,21"/>`
        : "";
  return k.on(
    k.TOP(x, y, z),
    `<g class="sheet ${cls}" transform="rotate(${rot} 12 16)"><rect class="paper" width="24" height="32" rx="1"/>${lines}${extra}</g>`,
  );
}
