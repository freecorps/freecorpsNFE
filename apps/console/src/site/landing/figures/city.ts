import { frame, plate, runScale, type Figure, type K, type Point } from "./kit.ts";

// Closing: a district of towers. The central tower issues notes: its floors
// light from the lobby up, its mast beacon flashes, and a dot of light flies
// to each rooftop; that tower then lights from the roof down. Hovering (or
// tapping) a tower lights it whole (city.client.ts). Everything moves by
// transform and opacity alone (#695, #884): a window is unlit with a lit copy and a
// bright copy over it that fade in and out, the beacon is three discs, and
// each flight's dot rides its curve by transform.

type Tier = { h: number; i: number };
type Roof = "tank" | "mast" | "spire" | "hvac" | "garden";
type Tower = {
  id: string;
  x: number;
  y: number;
  w: number;
  d: number;
  tiers: Tier[];
  roof: Roof[];
  ribbon?: boolean;
};

const G = 8;
const FLOOR = 8;
const LOBBY = 9;
const PITCH = 6.4;
const f = (v: number) => Number(v.toFixed(2));

const TOWERS: Tower[] = [
  {
    id: "a",
    x: 12,
    y: 12,
    w: 52,
    d: 52,
    tiers: [
      { h: 84, i: 0 },
      { h: 22, i: 7 },
    ],
    roof: ["hvac"],
  },
  {
    id: "b",
    x: 86,
    y: 12,
    w: 60,
    d: 54,
    tiers: [
      { h: 96, i: 0 },
      { h: 36, i: 6 },
      { h: 22, i: 13 },
    ],
    roof: ["mast"],
  },
  {
    id: "c",
    x: 160,
    y: 14,
    w: 52,
    d: 50,
    tiers: [{ h: 88, i: 0 }],
    roof: ["hvac", "tank"],
    ribbon: true,
  },
  { id: "d", x: 12, y: 86, w: 50, d: 54, tiers: [{ h: 60, i: 0 }], roof: ["hvac"] },
  {
    id: "e",
    x: 86,
    y: 86,
    w: 60,
    d: 60,
    tiers: [
      { h: 92, i: 0 },
      { h: 50, i: 7 },
      { h: 30, i: 15 },
    ],
    roof: ["spire"],
  },
  {
    id: "f",
    x: 160,
    y: 88,
    w: 54,
    d: 54,
    tiers: [
      { h: 70, i: 0 },
      { h: 24, i: 8 },
    ],
    roof: ["tank"],
    ribbon: true,
  },
  { id: "g", x: 12, y: 160, w: 52, d: 48, tiers: [{ h: 30, i: 0 }], roof: ["hvac"] },
  {
    id: "h",
    x: 86,
    y: 160,
    w: 58,
    d: 50,
    tiers: [{ h: 44, i: 0 }],
    roof: ["garden"],
    ribbon: true,
  },
  { id: "i", x: 160, y: 162, w: 54, d: 46, tiers: [{ h: 36, i: 0 }], roof: ["hvac"] },
];

const PW = 226;
const PD = 222;

// Deterministic "random" for dark windows.
const hash = (a: number, b: number, c: number) => {
  const v = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return v - Math.floor(v);
};
const dc = (t: number) => `ct-d${Math.max(0, Math.round(t * 10))}`;

function height(t: Tower) {
  return t.tiers.reduce((a, b) => a + b.h, 0);
}

type Cell = [u: number, w: number, h: number];

// Windows of one face row, in face units from the row's top: `base` draws the
// ones that take part in the wave and the few that stay dark; `lit` lists the
// wave's ones again and `mullions` a ribbon's dividers, which tower() draws
// in screen units over the lit copies (see there).
function row(width: number, seed: number, ribbon: boolean) {
  if (ribbon) {
    const dark = hash(seed, 1, width) < 0.25;
    const mullions: number[] = [];
    for (let x = 3 + PITCH; x < width - 4; x += PITCH) mullions.push(x);
    const cell: Cell = [3, width - 6, 3.6];
    return {
      base: `<rect class="ct-w${dark ? " ct-off" : ""}" x="3" y="0" width="${f(width - 6)}" height="3.6"/>`,
      lit: dark ? [] : [cell],
      mullions,
    };
  }
  const cols = Math.floor((width - 4) / PITCH);
  const x0 = (width - (cols - 1) * PITCH - 3.4) / 2;
  let on = "";
  let off = "";
  const lit: Cell[] = [];
  for (let i = 0; i < cols; i++) {
    const r = `M${f(x0 + i * PITCH)} 0h3.4v4.2h-3.4Z`;
    if (hash(seed, i, cols) < 0.3) off += r;
    else {
      on += r;
      lit.push([x0 + i * PITCH, 3.4, 4.2]);
    }
  }
  return {
    base:
      (on ? `<path class="ct-w" d="${on}"/>` : "") +
      (off ? `<path class="ct-w ct-off" d="${off}"/>` : ""),
    lit,
    mullions: [] as number[],
  };
}

function tank(k: K, cx: number, cy: number, z: number, r: number) {
  let s = "";
  for (const [dx, dy] of [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ])
    s += k.box(cx + dx! * r * 0.6 - 0.6, cy + dy! * r * 0.6 - 0.6, z, 1.2, 1.2, 7);
  const z1 = z + 7;
  s += k.rbox(cx - r, cy - r, z1, 2 * r, 2 * r, 11, r);
  const q = r / Math.SQRT2;
  const hoop = (zz: number) =>
    k.on(
      k.TOP(cx, cy, zz),
      `<path class="detail" d="M${f(q)} ${f(-q)}A${r} ${r} 0 0 1 ${f(-q)} ${f(q)}"/>`,
    );
  s += hoop(z1 + 3.5) + hoop(z1 + 7.5);
  s += k.poly(
    [
      [cx - q, cy + q, z1 + 11],
      [cx + q, cy - q, z1 + 11],
      [cx, cy, z1 + 16],
    ],
    "face roof",
  );
  return s;
}

function hvac(k: K, x: number, y: number, z: number) {
  return (
    k.box(x, y, z, 12, 9, 5) +
    k.on(
      k.TOP(x, y, z + 5),
      `<circle class="detail" cx="6" cy="4.5" r="3.4"/><circle class="detail" cx="6" cy="4.5" r="1"/>`,
    )
  );
}

// The mast's beacon. The transmitting one flashes (city.css): the steady disc
// gives way to a dim one when the loop starts, and a bright one over them
// fades out after each flash.
function mast(k: K, cx: number, cy: number, z: number, h: number, transmit: boolean, base = true) {
  const [x0, y0] = k.P(cx, cy, z);
  const [x1, y1] = k.P(cx, cy, z + h);
  const [xa, ya] = k.P(cx, cy, z + h * 0.45);
  return (
    (base ? k.box(cx - 2.5, cy - 2.5, z, 5, 5, 3) : "") +
    `<line class="ct-mast" x1="${x0}" y1="${y0! - (base ? 3 : 0)}" x2="${x1}" y2="${y1}"/>` +
    `<line class="ct-mast" x1="${xa! - 4}" y1="${ya}" x2="${xa! + 4}" y2="${ya}"/>` +
    (transmit ? ["ct-tx", "ct-tx-dim", "ct-tx-hi"] : ["lit"])
      .map(
        (c) =>
          `<circle class="ct-beacon ${c}${transmit ? " ct-d16" : ""}" cx="${x1}" cy="${y1}" r="1.7"/>`,
      )
      .join("")
  );
}

function tower(k: K, t: Tower, delay: (z: number, top: number) => number) {
  const top = G + height(t);
  let s = `<g class="ct-tower" data-tower="${t.id}">`;
  // Lit copies of the wave's windows by phase (delay class): every row of the
  // tower that lights at the same moment, on both faces, is one path in
  // screen units that fades in, because each animated element costs the
  // compositor a layer, and every layer costs each frame. Ribbon dividers
  // follow them, in one path, so they stay over the lit glass.
  const lit = new Map<string, string>();
  let mullions = "";
  s += k.box(t.x - 3, t.y - 3, G, t.w + 6, t.d + 6, 1.4, "ct-curb");
  let z = G + 1.4;
  t.tiers.forEach((tier, n) => {
    const x = t.x + tier.i;
    const y = t.y + tier.i;
    const w = t.w - 2 * tier.i;
    const d = t.d - 2 * tier.i;
    const zt = z + tier.h;
    s += k.box(x, y, z, w, d, tier.h);
    s += k.on(
      k.TOP(x, y, zt),
      `<rect class="detail" x="2" y="2" width="${w - 4}" height="${d - 4}"/>`,
    );
    // Each face: its plane, its width, where a point of it (u along, v down
    // from the top) falls on screen and how far a step on it goes there, with
    // the plane's own rounding (see plane() in iso.ts), so the copies land
    // exactly on the windows.
    type At = (u: number, v: number) => string;
    const onScreen = (o: [number, number], u: [number, number]): [At, At] => {
      const by = (a: number, b: number): [number, number] => [u[0] * a, u[1] * a + b];
      return [
        (a, b) =>
          by(a, b)
            .map((c, i) => f(o[i]! + c))
            .join(" "),
        (a, b) => by(a, b).map(f).join(" "),
      ];
    };
    const r2 = (p: [number, number]): [number, number] => [f(p[0]), f(p[1])];
    const faces: [string, number, ...[At, At]][] = [
      [k.FRONT(x, y + d, zt), w, ...onScreen(k.P(x, y + d, zt), r2(k.D(1, 0, 0)))],
      [k.SIDE(x + w, y + d, zt), d, ...onScreen(k.P(x + w, y + d, zt), r2(k.D(0, -1, 0)))],
    ];
    for (const [plane, width, at, by] of faces) {
      let inner = `<line class="detail" x1="0" y1="2.2" x2="${width}" y2="2.2"/>`;
      const bottom = n === 0 ? LOBBY + 3 : 3;
      for (let v = 5; tier.h - v - 4.2 >= bottom; v += FLOOR) {
        const zz = zt - v;
        const r = row(width, zz * 3 + width + t.x, !!t.ribbon);
        inner += `<g transform="translate(0 ${v})">${r.base}</g>`;
        const cls = dc(delay(zz, top));
        for (const [u, cw, ch] of r.lit)
          lit.set(
            cls,
            `${lit.get(cls) ?? ""}M${at(u, v)}l${by(cw, 0)}l${by(0, ch)}l${by(-cw, 0)}Z`,
          );
        for (const u of r.mullions) mullions += `M${at(u, v)}l${by(0, 3.6)}`;
      }
      if (n === 0) {
        const v0 = tier.h - LOBBY;
        inner += `<rect class="face ct-canopy" x="1.5" y="${v0 - 1.6}" width="${width - 3}" height="1.6"/>`;
        inner += `<rect class="glass hot" x="3" y="${v0 + 1.2}" width="${width - 6}" height="${LOBBY - 1.2}"/>`;
        for (let m = 3 + 6; m < width - 4; m += 6)
          inner += `<line class="ct-mull" x1="${m}" y1="${v0 + 1.2}" x2="${m}" y2="${tier.h}"/>`;
        if (plane === faces[0]![0])
          inner += `<rect class="lit" x="${f(width / 2 - 4)}" y="${v0 + 2.6}" width="8" height="${LOBBY - 2.6}"/>`;
      }
      s += k.on(plane, inner);
    }
    z = zt;
  });
  // Over the windows, under the roof: nothing drawn in between reaches them.
  for (const [cls, d] of lit)
    s += `<path class="ct-w-on ${cls}" d="${d}"/><path class="ct-w-hi ${cls}" d="${d}"/>`;
  if (mullions) s += `<path class="ct-rib-m" d="${mullions}"/>`;

  // Rooftop.
  const last = t.tiers[t.tiers.length - 1]!;
  const rx = t.x + last.i;
  const ry = t.y + last.i;
  const rw = t.w - 2 * last.i;
  const rd = t.d - 2 * last.i;
  for (const item of t.roof) {
    if (item === "tank") s += tank(k, rx + rw * 0.35, ry + rd * 0.4, top, 6);
    if (item === "hvac") s += hvac(k, rx + 6, ry + 7, top) + hvac(k, rx + 22, ry + 7, top);
    if (item === "mast") s += mast(k, rx + rw / 2, ry + rd / 2, top, 30, false);
    if (item === "garden")
      s += k.on(
        k.TOP(rx, ry, top),
        Array.from({ length: 3 }, (_, i) =>
          Array.from(
            { length: 2 },
            (_, j) =>
              `<rect class="face top ct-solar" x="${6 + j * 24}" y="${7 + i * 12}" width="21" height="9"/>` +
              `<line class="detail" x1="${6 + j * 24 + 7}" y1="${7 + i * 12}" x2="${6 + j * 24 + 7}" y2="${16 + i * 12}"/>` +
              `<line class="detail" x1="${6 + j * 24 + 14}" y1="${7 + i * 12}" x2="${6 + j * 24 + 14}" y2="${16 + i * 12}"/>`,
          ).join(""),
        ).join(""),
      );
    if (item === "spire") {
      const h = 36;
      const cx = rx + rw / 2;
      const cy = ry + rd / 2;
      s += k.poly(
        [
          [rx, ry + rd, top],
          [rx + rw, ry + rd, top],
          [cx, cy, top + h],
        ],
        "face front",
      );
      s += k.poly(
        [
          [rx + rw, ry + rd, top],
          [rx + rw, ry, top],
          [cx, cy, top + h],
        ],
        "face side",
      );
      s += k.on(
        k.FRONT(rx, ry + rd, top),
        `<rect class="lit ct-crown" x="0" y="-1.2" width="${rw}" height="1.6"/>`,
      );
      s += k.on(
        k.SIDE(rx + rw, ry + rd, top),
        `<rect class="lit ct-crown" x="0" y="-1.2" width="${rd}" height="1.6"/>`,
      );
      s += mast(k, cx, cy, top + h, 24, true, false);
    }
  }
  return `${s}</g>`;
}

// The scene's frame, the beacon the dots leave from and when each tower's
// dot lands (seconds into the loop).
const LAUNCH = 1.6;
const TRAVEL = 0.9;
function scene() {
  const e = TOWERS.find((t) => t.id === "e")!;
  const eTop = G + height(e) + 36 + 24 + 4;
  const origin: Point = [e.x + e.w / 2, e.y + e.d / 2, eTop];
  // Launch order: back row first, then sideways, then the front.
  const order = ["b", "f", "a", "h", "c", "d", "i", "g"];
  const arrive = new Map<string, number>();
  order.forEach((id, i) => arrive.set(id, LAUNCH + i * 0.3 + TRAVEL));
  const k = frame([[0, 0, 0], [PW, 0, 0], [0, PD, 0], [PW, PD, 0], origin], 0.03);
  return { k, origin, arrive };
}

// Flights: from the beacon to each roof, an arc of 24 straight legs, on
// screen.
function flights(k: K, origin: Point) {
  return TOWERS.filter((t) => t.id !== "e").map((t) => {
    const to: Point = [
      t.x + t.w / 2 + (t.roof.includes("tank") ? 8 : 0),
      t.y + t.d / 2,
      G + height(t) + 1,
    ];
    const lift = Math.max(origin[2], to[2]) + 26;
    const pts: [number, number][] = [];
    for (let i = 0; i <= 24; i++) {
      const u = i / 24;
      const m = (a: number, b: number, c: number) =>
        (1 - u) ** 2 * a + 2 * (1 - u) * u * b + u * u * c;
      pts.push(
        k.P(
          m(origin[0], (origin[0] + to[0]) / 2, to[0]),
          m(origin[1], (origin[1] + to[1]) / 2, to[1]),
          m(origin[2], lift, to[2]),
        ),
      );
    }
    return { id: t.id, pts };
  });
}

// The flights' keyframes for city.css (ct-fly-<id>), which a CSS file must
// hold: the page's CSP refuses style attributes. Print them with
//   bun -e 'import { cityFlightKeyframes as c } from "./apps/console/src/site/landing/figures/city.ts"; console.log(c())'
// and paste them over the ones in city.css whenever a flight moves. The dot's
// head runs the arc at the speed the dash offset did, 100.5 hundredths of its
// length in 10% of the loop, and stops at the roof (100): a stop every other
// vertex (within half a unit of the arc), at its share of the length, turned
// along the legs beside it; where the arc folds back on itself the dot turns
// at once.
export function cityFlightKeyframes() {
  const { k, origin } = scene();
  const r = (v: number, d: number) => Number(v.toFixed(d));
  const stop = (pct: number | string, [x, y]: [number, number], deg: number) =>
    `  ${pct} {\n    transform: translate(${r(x, 1)}px, ${r(y, 1)}px) rotate(${Math.round(deg)}deg);\n  }\n`;
  return flights(k, origin)
    .map(({ id, pts: all }) => {
      const pts = all.filter((_, i) => i % 2 === 0);
      const cum = [0];
      for (let i = 1; i < pts.length; i++)
        cum.push(
          cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]),
        );
      const total = cum[cum.length - 1]!;
      const ang = pts
        .slice(1)
        .map((p, i) => (Math.atan2(p[1] - pts[i]![1], p[0] - pts[i]![0]) * 180) / Math.PI);
      for (let i = 1; i < ang.length; i++) {
        while (ang[i]! - ang[i - 1]! > 180) ang[i]! -= 360;
        while (ang[i]! - ang[i - 1]! < -180) ang[i]! += 360;
      }
      let css = `@keyframes ct-fly-${id} {\n`;
      pts.forEach((p, i) => {
        const pct = r((10 * ((100 * cum[i]!) / total)) / 100.5, 2);
        if (i === 0) css += stop("0%", p, ang[0]!);
        else if (i === pts.length - 1) css += stop(`${pct}%,\n  100%`, p, ang[i - 1]!);
        else if (Math.abs(ang[i]! - ang[i - 1]!) > 170)
          css += stop(`${pct}%`, p, ang[i - 1]!) + stop(`${r(pct + 0.01, 2)}%`, p, ang[i]!);
        else css += stop(`${pct}%`, p, (ang[i - 1]! + ang[i]!) / 2);
      });
      return `${css}}`;
    })
    .join("\n");
}

export function city(): Figure {
  const { k, origin, arrive } = scene();
  let s = plate(k, 0, 0, PW, PD, 8, 12);
  // Street centre lines.
  s += k.on(
    k.TOP(0, 0, G),
    [79, 153]
      .map(
        (c) =>
          `<line class="ct-lane" x1="10" y1="${c}" x2="${PW - 10}" y2="${c}"/><line class="ct-lane" x1="${c}" y1="10" x2="${c}" y2="${PD - 10}"/>`,
      )
      .join(""),
  );

  const sorted = TOWERS.slice().sort((a, b) => a.x + a.y - (b.x + b.y) || a.x - b.x);
  for (const t of sorted) {
    if (t.id === "e") {
      s += tower(k, t, (z) => 0.1 + ((z - G) / (height(t) - 4)) * 1.4);
    } else {
      const at = arrive.get(t.id)!;
      s += tower(k, t, (z, top) => at + ((top - z) / top) * 1.1);
    }
  }

  // Flights: a dot of light leaves the beacon and lands on each roof. The
  // dot is a dash 2.5 hundredths of the flight long that rides the arc by
  // transform (cityFlightKeyframes). Its glow sits on a still group inside
  // the moving one: a filter around a moving part would repaint it every
  // frame (#884), and the clear box gives the flat line's filter region (its
  // box and 60% more) room for the whole blur.
  for (const { id, pts } of flights(k, origin)) {
    const len = 2.5 * runScale(pts);
    s +=
      `<g class="ct-fly ct-fly-${id} ${dc(arrive.get(id)! - TRAVEL)}"><g class="ct-glow">` +
      `<rect class="ct-box" x="${f(-len - 10)}" y="-10" width="${f(len + 20)}" height="20"/>` +
      `<line class="ct-dot" x1="${f(-len)}" y1="0" x2="0" y2="0"/></g></g>`;
  }
  return { name: "city", svg: s, viewBox: k.viewBox };
}
