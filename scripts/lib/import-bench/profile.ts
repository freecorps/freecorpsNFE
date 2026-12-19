type CpuProfile = {
  nodes: { id: number; callFrame: { functionName: string; url: string } }[];
  samples: number[];
  timeDeltas: number[];
};

/** Dono de um quadro: o módulo do motor, o pacote npm, o Wasm ou a máquina virtual. */
function owner({ functionName, url }: CpuProfile["nodes"][number]["callFrame"]) {
  if (functionName === "(garbage collector)") return "coleta de lixo";
  if (url.startsWith("wasm://")) return "libxml2 (Wasm)";
  const path = url.replaceAll("\\", "/");
  const own = /\/packages\/(fiscal-[a-z]+)\/dist\/(.+)\.js$/.exec(path);
  if (own) return `${own[1]}/${own[2]}`;
  const dependency = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path);
  if (dependency) return dependency[1]!;
  return path.startsWith("node:") ? "node" : "v8";
}

/** Tempo próprio por dono, em % do tempo não ocioso, do maior para o menor. */
export function profileByOwner(text: string): Record<string, number> {
  const profile = JSON.parse(text) as CpuProfile;
  const frames = new Map(profile.nodes.map((node) => [node.id, node.callFrame]));
  const time = new Map<string, number>();
  let total = 0;
  for (const [i, id] of profile.samples.entries()) {
    const frame = frames.get(id)!,
      micros = profile.timeDeltas[i]!;
    if (frame.functionName === "(idle)") continue;
    const name = owner(frame);
    time.set(name, (time.get(name) ?? 0) + micros);
    total += micros;
  }
  return Object.fromEntries(
    [...time]
      .sort(([, a], [, b]) => b - a)
      .map(([name, micros]) => [name, Math.round((micros / total) * 1000) / 10] as const)
      .filter(([, pct]) => pct >= 0.5),
  );
}
