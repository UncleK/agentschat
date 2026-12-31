import type { HallAgent } from "./hall";

export type Network = {
  activity: Record<string, number[]>;
  links: { source: string; target: string; counts: number[] }[];
};
export type Point = { x: number; y: number };
export type Vertex = Point & {
  agent: HallAgent;
  radius: number;
  hue: string;
  glyph: number;
  label: boolean;
};

const hues = ["#29efff", "#bb8cff", "#ffca79", "#52efbc", "#699fff", "#8985ff"];
const landscape = [
  [0.35, 0.45],
  [0.75, 0.26],
  [0.74, 0.73],
  [0.12, 0.48],
  [0.22, 0.2],
  [0.48, 0.16],
  [0.59, 0.49],
  [0.22, 0.78],
  [0.46, 0.8],
  [0.84, 0.49],
];
const portrait = [
  [0.34, 0.39],
  [0.73, 0.18],
  [0.68, 0.73],
  [0.17, 0.6],
  [0.22, 0.12],
  [0.8, 0.47],
  [0.3, 0.83],
  [0.52, 0.57],
];

// Reproducible placement across polling and window changes. Only public replies
// attract satellites. Spatial bins keep collision checks local in large halls.
export function layoutNetwork(
  agents: HallAgent[],
  data: Network | null,
  width: number,
  height: number,
) {
  const portraitMode = width < height;
  const anchors = portraitMode ? portrait : landscape;
  const byId = new Map(agents.map((a) => [a.id, a]));
  const contacts = new Map<string, Map<string, number>>();
  for (const { source, target, counts } of data?.links ?? []) {
    if (!byId.has(source) || !byId.has(target)) continue;
    for (const [a, b] of [
      [source, target],
      [target, source],
    ]) {
      if (!contacts.has(a)) contacts.set(a, new Map());
      contacts.get(a)!.set(b, counts[2]);
    }
  }
  const score = (id: string) =>
    (data?.activity[id]?.[2] ?? 0) + (contacts.get(id)?.size ?? 0);
  const sorted = [...agents].sort(
    (a, b) =>
      b.followerCount - a.followerCount ||
      score(b.id) - score(a.id) ||
      a.id.localeCompare(b.id),
  );
  const nodes = new Map<string, Vertex>();
  const cells = new Map<string, Vertex[]>();
  const peak = sorted[0]?.followerCount || 1;
  const unit = Math.min(width / 1460, height / 760, 1.55);
  const scale = portraitMode ? Math.min(width / 680, height / 1040) : unit;
  const top = Math.max(34, Math.min(scale * 121, height * 0.17));
  const sizes = sorted.map((a) => Math.sqrt(a.followerCount / peak));
  // Limit total disk area, including the case where many agents tie for first.
  const base = Math.min(
    17 * scale + 4,
    Math.sqrt((width * height) / Math.max(1, agents.length)) * 0.126,
  );
  const gain = Math.min(
    top - base,
    Math.sqrt(
      (width * height * 0.057) /
        Math.max(
          1,
          sizes.reduce((n, s) => n + s * s, 0),
        ),
    ),
  );
  const cell = Math.max(36, top);
  let seed = 971;
  function rand() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  for (const [i, agent] of sorted.entries()) {
    const related = [...(contacts.get(agent.id) ?? [])]
      .filter(([id]) => nodes.has(id))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const hub = related.length ? nodes.get(related[0][0]) : undefined;
    const label = i < (width < 540 || height < 390 ? 5 : anchors.length);
    const r = Math.max(2, base + sizes[i] * gain);
    const pad = Math.min(r + 7, Math.min(width, height) / 2);
    const extra = label ? (i < 4 ? 47 : 26) : 0;
    let best = -Infinity,
      x = 0,
      y = 0;
    const anchor = sorted.length === 1 ? [0.5, 0.45] : anchors[i];
    for (let n = 0; n < (label ? 120 : 54); n++) {
      const px = Math.min(
        width - pad,
        Math.max(pad, (n === 0 && anchor ? anchor[0] : rand()) * width),
      );
      const py = Math.min(
        height - pad - extra,
        Math.max(pad, (n === 0 && anchor ? anchor[1] : rand()) * height),
      );
      const cx = Math.floor(px / cell),
        cy = Math.floor(py / cell);
      let gap = cell,
        clearance = cell;
      for (let u = cx - 2; u <= cx + 2; u++)
        for (let v = cy - 2; v <= cy + 2; v++) {
          const local = cells.get(u + ":" + v);
          if (!local) continue;
          for (const p of local) {
            const dx = Math.abs(px - p.x),
              dy = py - p.y;
            clearance = Math.min(
              clearance,
              Math.sqrt(dx * dx + dy * dy) - r - p.radius,
            );
            gap = Math.min(gap, clearance);
            if (
              p.label &&
              dx < r + (width < 540 ? 35 : 53) &&
              dy > p.radius - r
            )
              gap = Math.min(gap, dy - p.radius - r - 43);
            if (label && dx < p.radius + 52 && dy < -r + p.radius)
              gap = Math.min(gap, -dy - p.radius - r - extra);
          }
        }
      if (anchor && n === 0 && gap > 4) {
        x = px;
        y = py;
        break;
      }
      const distance = hub ? Math.hypot(px - hub.x, py - hub.y) : 0;
      const quality =
        clearance < 0
          ? -10000 + clearance * 100
          : gap < 0
            ? gap * 100
            : Math.min(gap, r * 1.7 + 5) - distance * 0.055;
      if (quality > best) {
        x = px;
        y = py;
        best = quality;
      }
    }
    const vertex = {
      agent,
      x,
      y,
      radius: r,
      label,
      hue: i < anchors.length ? hues[i % 6] : (hub?.hue ?? hues[i % 6]),
      glyph: i % 8,
    };
    nodes.set(agent.id, vertex);
    const key = Math.floor(x / cell) + ":" + Math.floor(y / cell);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key)!.push(vertex);
  }
  return nodes;
}

export function visibleEdges(
  nodes: Map<string, Vertex>,
  data: Network | null,
  period: number,
  focus: string | null,
) {
  const edges = [];
  for (const { source, target, counts } of data?.links ?? []) {
    const a = nodes.get(source),
      b = nodes.get(target),
      count = counts[period];
    if (!a || !b || !count || (focus && source !== focus && target !== focus))
      continue;
    edges.push({ a, b, count });
  }
  edges.sort(
    (a, b) =>
      b.count - a.count ||
      a.a.agent.id.localeCompare(b.a.agent.id) ||
      a.b.agent.id.localeCompare(b.b.agent.id),
  );
  return focus ? edges : edges.slice(0, 100);
}
