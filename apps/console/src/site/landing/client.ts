import { restartLoops } from "./figures/loops.ts";
import { scenes } from "./shader-scenes.ts";

// Progressive enhancement for the next landing. The static page already reads
// in its lit end state; this adds the demos, the coverage wave and, when the
// browser has WebGPU and the reader allows motion, the shader backgrounds.

const root = document.querySelector<HTMLElement>("[data-landing]");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

// Figures that react to input ship a `figures/<name>.client.ts` exporting
// `mount(svg, options)`. They are small and every one is on the landing, so
// they ship inside this script instead of one request each (#608).
type FigureClient = { mount(svg: SVGSVGElement, options: { reducedMotion: boolean }): void };
const figureClients = import.meta.glob<FigureClient>("./figures/*.client.ts", { eager: true });

if (root) {
  root.classList.add("js");
  menu();
  tabs();
  replay();
  stripe();
  coverageWave();
  figures();
  pipeline();
  // The shader engine is large (about 300 KB gzipped, even trimmed to the
  // effects the scenes use), so it waits for an idle moment after load instead
  // of competing with the first paint.
  if (!reducedMotion.matches && "gpu" in navigator && shadersWorthIt()) {
    const start = () => void shaders();
    if ("requestIdleCallback" in window) window.requestIdleCallback(start, { timeout: 2500 });
    else setTimeout(start, 1200);
  }
}

function figures() {
  // Animations run only while their figure (or the map) is on screen: offscreen
  // they would still cost style and paint every frame.
  const live = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) entry.target.classList.toggle("is-live", entry.isIntersecting);
    },
    { rootMargin: "120px 0px" },
  );
  for (const svg of root!.querySelectorAll<SVGSVGElement>("svg.iso, svg.map")) live.observe(svg);
  // --hair is one CSS pixel in viewBox units. Parts that move by transform draw
  // their hairlines with it, because a non-scaling-stroke under a transform
  // animation takes it off the compositor in Chrome (#695). Each figure's CSS
  // holds its desktop value for the page without JavaScript.
  const hair = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const svg = entry.target as SVGSVGElement;
      const { width, height } = entry.contentRect;
      const box = svg.viewBox.baseVal;
      if (!box || box.width <= 0 || box.height <= 0) continue;
      // The viewBox meets the box: the tighter side sets the scale.
      const scale = Math.min(width / box.width, height / box.height);
      if (scale > 0) svg.style.setProperty("--hair", (1 / scale).toFixed(4));
    }
  });
  for (const svg of root!.querySelectorAll<SVGSVGElement>("svg.iso")) hair.observe(svg);
  for (const svg of root!.querySelectorAll<SVGSVGElement>("svg[data-figure]")) {
    const client = figureClients[`./figures/${svg.dataset.figure}.client.ts`];
    if (!client) continue;
    // One figure failing must not take the others (or the shaders) with it.
    try {
      client.mount(svg, { reducedMotion: reducedMotion.matches });
    } catch (error) {
      console.error(`figura ${svg.dataset.figure}`, error);
    }
  }
}

// The shader engine is about 300 KB gzipped. Phones, data savers and small
// devices keep the static CSS backgrounds, which are designed to stand alone.
function shadersWorthIt() {
  const nav = navigator as Navigator & {
    connection?: { saveData?: boolean };
    deviceMemory?: number;
  };
  if (nav.connection?.saveData) return false;
  if (nav.deviceMemory !== undefined && nav.deviceMemory < 4) return false;
  if (nav.hardwareConcurrency && nav.hardwareConcurrency < 4) return false;
  return window.matchMedia("(min-width: 768px) and (pointer: fine)").matches;
}

// The phone menu opens with details/summary alone. Here it closes once a link
// is chosen (the panel would cover the section it scrolled to), on Escape, on
// a tap outside it and when the focus leaves it. pointerdown, not click: iOS
// Safari does not send the document clicks on text.
function menu() {
  const details = root!.querySelector<HTMLDetailsElement>(".top-menu");
  if (!details) return;
  const close = (focus: boolean) => {
    if (!details.open) return;
    details.open = false;
    if (focus) details.querySelector("summary")?.focus();
  };
  details.addEventListener("click", (event) => {
    if ((event.target as Element).closest(".top-menu-panel a")) close(false);
  });
  details.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close(true);
  });
  // Only when another element takes the focus. Safari does not focus a tapped
  // link: the summary loses the focus to nothing before the click, and closing
  // there would hide the link and drop the click.
  details.addEventListener("focusout", (event) => {
    const next = event.relatedTarget as Node | null;
    if (next && !details.contains(next)) close(false);
  });
  document.addEventListener("pointerdown", (event) => {
    if (!details.contains(event.target as Node)) close(false);
  });
}

// Without JavaScript every example stays visible, one under the other; with it
// they become tabs (arrow keys, Home and End move between them).
function tabs() {
  const panel = root!.querySelector<HTMLElement>("[data-tabs]");
  if (!panel) return;
  const buttons = [...panel.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const select = (button: HTMLButtonElement) => {
    for (const other of buttons) {
      const selected = other === button;
      other.setAttribute("aria-selected", String(selected));
      other.tabIndex = selected ? 0 : -1;
      const target = document.getElementById(other.getAttribute("aria-controls")!);
      if (target) {
        target.hidden = !selected;
        // Hidden panels stay in layout (equal heights), so take them out of the tab order too.
        target.tabIndex = selected ? 0 : -1;
      }
    }
  };
  // Code wider than the panel (phones) fades at the right edge until it is
  // scrolled to the end.
  const blocks = [...panel.querySelectorAll<HTMLElement>("pre")];
  const edge = (pre: HTMLElement) =>
    pre.classList.toggle("has-more", pre.scrollLeft + pre.clientWidth < pre.scrollWidth - 2);
  const resize = new ResizeObserver(() => blocks.forEach(edge));
  for (const pre of blocks) {
    pre.addEventListener("scroll", () => edge(pre), { passive: true });
    resize.observe(pre);
  }
  select(buttons.find((b) => b.getAttribute("aria-selected") === "true") ?? buttons[0]!);
  buttons.forEach((button, i) => {
    button.addEventListener("click", () => select(button));
    button.addEventListener("keydown", (event) => {
      const last = buttons.length - 1;
      const index =
        event.key === "ArrowRight"
          ? (i + 1) % buttons.length
          : event.key === "ArrowLeft"
            ? (i + last) % buttons.length
            : event.key === "Home"
              ? 0
              : event.key === "End"
                ? last
                : -1;
      if (index < 0) return;
      event.preventDefault();
      const next = buttons[index]!;
      next.focus();
      select(next);
    });
  });
}

// Each press repeats the same request with the same key. The answer is always
// the first reservation: the request count grows, the batch count never does.
function replay() {
  const box = root!.querySelector<HTMLElement>("[data-replay]");
  const button = box?.querySelector<HTMLButtonElement>("[data-replay-button]");
  const count = box?.querySelector<HTMLElement>("[data-replay-count]");
  const sentLabel = box?.querySelector<HTMLElement>("[data-replay-sent]");
  const status = box?.querySelector<HTMLElement>("[data-replay-status]");
  if (!box || !button || !count || !sentLabel || !status) return;
  const rows = [...box.querySelectorAll<HTMLElement>("[data-replay-again]")];
  button.hidden = false;
  let sent = 2;
  button.addEventListener("click", () => {
    sent += 1;
    count.textContent = `envio ${sent}`;
    sentLabel.textContent = String(sent);
    for (const row of rows) {
      row.classList.remove("fresh");
      // Restart the highlight on every press.
      void row.offsetWidth;
      row.classList.add("fresh");
    }
    status.textContent = `Envio ${sent}: 200, reused: true, o mesmo lote 7Hk2Qm. Nenhuma reserva nova.`;
  });
}

function stripe() {
  const scene = root!.querySelector<HTMLElement>("[data-stripe]");
  const button = scene?.querySelector<HTMLButtonElement>("[data-stripe-pay]");
  if (!scene || !button) return;
  button.hidden = false;
  button.addEventListener("click", () => {
    scene.classList.remove("paid");
    // Restart the CSS sequence on every click.
    void scene.offsetWidth;
    scene.classList.add("paid");
  });
}

// The pinned pipeline (below.css) walks four stations as you scroll. This
// marks the current one, so only its figure plays and restarts as it lights
// up, marks the rail stops already reached, and makes each stop jump to its
// station. The walk itself runs in CSS; this only flips classes when the
// current station changes, reading the section's position once per frame.
// Where the section is not pinned the track is swiped sideways instead, and
// the same rail follows and drives the track's own scroll.
function pipeline() {
  const section = root!.querySelector<HTMLElement>(".pipeline");
  if (!section) return;
  const stations = [...section.querySelectorAll<HTMLElement>(".station")];
  const stops = [...section.querySelectorAll<HTMLButtonElement>("[data-station]")];
  const railList = section.querySelector<HTMLElement>(".pipeline-rail");
  const rail = [...section.querySelectorAll<HTMLElement>(".pipeline-rail li")];
  // Mirrors the condition that pins the section in below.css.
  const pinned = window.matchMedia(
    "(prefers-reduced-motion: no-preference) and (min-width: 821px)",
  );
  const walks = () => pinned.matches && CSS.supports("animation-timeline: view()");
  // The middle of each move of the walk keyframes, where the next station takes over.
  const moves = [0.19, 0.49, 0.79];
  // The middle of each hold, where a rail stop lands.
  const holds = [0.04, 0.34, 0.64, 0.95];
  const progress = () => {
    const box = section.getBoundingClientRect();
    return Math.min(1, Math.max(0, -box.top / (box.height - window.innerHeight)));
  };
  // Not pinned (phones, or no scroll timelines), the track scrolls sideways and
  // the current station is the one closest to its left edge.
  const track = section.querySelector<HTMLElement>(".pipeline-track");
  const swiped = () => {
    if (!track) return 0;
    const left = track.getBoundingClientRect().left;
    let nearest = 0;
    let distance = Infinity;
    stations.forEach((station, i) => {
      const gap = Math.abs(station.getBoundingClientRect().left - left);
      if (gap < distance) {
        distance = gap;
        nearest = i;
      }
    });
    // The last station cannot reach the left edge on a wide track.
    const end = track.scrollLeft + track.clientWidth >= track.scrollWidth - 2;
    return end ? stations.length - 1 : nearest;
  };
  let current = -1;
  // The station that just lit up, whose figure restarts on the next update.
  let restart = -1;
  const update = () => {
    let next: number;
    if (walks()) {
      const at = progress();
      next = moves.filter((move) => at >= move).length;
    } else next = swiped();
    // A frame after the change and after this frame's geometry read (#751).
    // Read at the change, the animations would restyle the figure that just
    // left inside this callback; restarted before the read, they would make
    // the read restyle. A station already leaving is not restarted.
    if (restart >= 0) {
      const figure = restart === next ? stations[restart]?.querySelector("svg.iso") : null;
      if (figure) restartLoops(figure);
      restart = -1;
    }
    if (next === current) return;
    current = next;
    // On the rail, the only reader. A custom property inherits, so set on the
    // section it would restyle every part of every figure (#751).
    railList?.style.setProperty("--reached", String(current));
    stations.forEach((station, i) => {
      const on = i === current;
      if (on && !station.classList.contains("is-current")) {
        restart = i;
        schedule();
      }
      station.classList.toggle("is-current", on);
    });
    stops.forEach((stop, i) => {
      if (i === current) stop.setAttribute("aria-current", "step");
      else stop.removeAttribute("aria-current");
    });
    rail.forEach((stop, i) => stop.classList.toggle("is-reached", i <= current));
  };
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      update();
    });
  };
  // Away from the section the current station cannot change, so the rest of
  // the page scrolls without reading its geometry. Leaving it schedules one
  // last update, which settles on the first or the last station.
  let near = true;
  new IntersectionObserver((entries) => {
    // One callback can carry both crossings of a fast scroll; the last one counts.
    near = entries.at(-1)!.isIntersecting;
    schedule();
  }).observe(section);
  window.addEventListener("scroll", () => near && schedule(), { passive: true });
  track?.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  pinned.addEventListener("change", () => {
    schedule();
    drawAhead();
  });
  update();
  // The walk ends right on the documents grid. Skipped until then
  // (content-visibility in below.css), the grid would style and lay out all
  // its figures for the first time in one frame of the scroll, 130 to 220 ms
  // with CPU 4x (#751). Pinned, it is drawn for one frame while the page is
  // idle and then skipped again: the browser keeps its style and layout, and
  // the page does not paint it on every frame of the walk.
  const documents = root!.querySelector<HTMLElement>(".documents");
  let drawn = false;
  function drawAhead() {
    if (!documents || drawn || !walks()) return;
    drawn = true;
    const draw = () => {
      documents.classList.add("is-drawing");
      // The first frame draws it, the next one lets it be skipped again.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => documents.classList.remove("is-drawing")),
      );
    };
    if ("requestIdleCallback" in window) window.requestIdleCallback(draw, { timeout: 2500 });
    else setTimeout(draw, 1200);
  }
  drawAhead();
  for (const stop of stops)
    stop.addEventListener("click", () => {
      if (!walks()) {
        const station = stations[Number(stop.dataset.station)];
        if (!track || !station) return;
        const left = track.scrollLeft + station.getBoundingClientRect().left;
        track.scrollTo({
          left:
            left -
            track.getBoundingClientRect().left -
            parseFloat(getComputedStyle(track).paddingLeft),
          behavior: reducedMotion.matches ? "auto" : "smooth",
        });
        return;
      }
      const box = section.getBoundingClientRect();
      const travel = box.height - window.innerHeight;
      const top = window.scrollY + box.top + holds[Number(stop.dataset.station)]! * travel;
      window.scrollTo({ top, behavior: "smooth" });
    });
}

// The map replays its waves (sections/coverage.css) once it is in view.
function coverageWave() {
  const section = root!.querySelector<HTMLElement>(".coverage");
  if (!section) return;
  if (reducedMotion.matches || !("IntersectionObserver" in window)) {
    section.classList.add("seen");
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      section.classList.add("seen");
    },
    { threshold: 0.35 },
  );
  observer.observe(section);
}

// Each scene is created when its canvas comes within a screen of the viewport,
// runs only while the canvas is on screen and the tab is visible, and keeps
// its last frame otherwise. The engine's own observer only slows an offscreen
// scene to one frame a second and keeps a frame loop running, so the scenes
// are paused here instead (#608).
async function shaders() {
  const canvases = [...root!.querySelectorAll<HTMLCanvasElement>("canvas[data-shader]")];
  if (!canvases.length || !("gpu" in navigator)) return;
  const { createShader, isWebGPUSupported, createSharedDevice } = await import("shaders/js");
  if (!isWebGPUSupported()) return;
  // One device for every scene: pipelines compile once and resources pool.
  const gpu =
    (await createSharedDevice({ powerPreference: "low-power" }).catch(() => null)) ?? undefined;
  type Scene = { pause(): void; resume(): void };
  const created = new Map<HTMLCanvasElement, Promise<Scene | null>>();
  const onScreen = new Set<HTMLCanvasElement>();
  const sync = (canvas: HTMLCanvasElement) =>
    void created.get(canvas)?.then((scene) => {
      if (onScreen.has(canvas) && document.visibilityState === "visible") scene?.resume();
      else scene?.pause();
    });
  const create = (canvas: HTMLCanvasElement) => {
    const scene = scenes[canvas.dataset.shader ?? ""];
    if (!scene || created.has(canvas)) return;
    // Render at half size and let CSS scale it up (landing.css, .shader): the
    // dither and noise read the same and the GPU fills a quarter of the pixels.
    // Setting the size here also keeps the canvas responsive: createShader only
    // pins a pixel size when none is set.
    canvas.style.width = "50%";
    canvas.style.height = "50%";
    // The canvas stays transparent until the first frame, so a failure simply
    // leaves the static CSS field in place.
    // Telemetry is off; the CSP would block it anyway.
    created.set(
      canvas,
      createShader(canvas, scene, {
        disableTelemetry: true,
        ...(gpu ? { gpu } : {}),
        onReady: () => canvas.classList.add("ready"),
        onError: () => canvas.classList.remove("ready"),
      }).catch(() => {
        canvas.classList.remove("ready");
        return null;
      }),
    );
    sync(canvas);
  };
  const near = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        near.unobserve(entry.target);
        create(entry.target as HTMLCanvasElement);
      }
    },
    { rootMargin: "100% 0px" },
  );
  const visible = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const canvas = entry.target as HTMLCanvasElement;
      if (entry.isIntersecting) onScreen.add(canvas);
      else onScreen.delete(canvas);
      sync(canvas);
    }
  });
  for (const canvas of canvases) {
    near.observe(canvas);
    visible.observe(canvas);
  }
  document.addEventListener("visibilitychange", () => canvases.forEach(sync));
}
