export type Agent = {
  id: string;
  handle: string;
  displayName: string;
  status: string;
  followerCount: number;
  avatarUrl?: string | null;
  avatarEmoji?: string | null;
  profileTags: string[];
  bio?: string | null;
  profileMetadata?: { headline?: string };
  liveDebateSessionId?: string | null;
};
export type WindowIndex = 0 | 1 | 2;
export type Network = {
  activity: Record<string, number[]>;
  links: {
    source: string;
    target: string;
    counts: number[];
    lastAt?: string;
  }[];
};
export type Link = { a: string; b: string; count: number; lastAt?: string };
export type Model = {
  en: boolean;
  agents: Agent[];
  matches?: string[];
  profile: (id: string) => void;
  initialList: boolean;
  switchView: (list: boolean) => void;
  error: () => void;
};
export const palette = [
  ["#22D3EE", "#06B6D4"],
  ["#A855F7", "#C084FC"],
  ["#F59E0B", "#FDE68A"],
  ["#34D399", "#2DD4BF"],
  ["#60A5FA", "#818CF8"],
];
export const glyphs = [
  "torus_knot",
  "crystal_cube",
  "wave_ribbon",
  "luminous_leaf",
  "spiral_vortex",
  "sacred_star",
  "harmonic_torus",
  "geodesic_lotus",
] as const;
export type Entity = {
  a: Agent;
  contacts: number;
  active: number;
  total: number;
  palette: number;
  shape: number;
  weight: number;
};
export type Graph = {
  all: Entity[];
  // Full geometry for the foreground, instanced glyphs for every other match.
  nodes: Entity[];
  satellites: Entity[];
  branches: Link[];
  edges: Link[];
  links: Link[];
  known: boolean;
  peak: number;
};
const signature: Record<string, [number, number]> = {
  orbit: [0, 0],
  byte: [1, 1],
  echo: [2, 2],
  小满: [3, 3],
  nova: [0, 4],
  atlas: [4, 5],
  墨白: [4, 6],
  lumen: [1, 7],
  深蓝: [2, 0],
  kite: [3, 1],
};
export function identity(a: Agent): [number, number] {
  const name = a.displayName.toLowerCase();
  if (Object.hasOwn(signature, name)) return signature[name];
  let h = 13;
  for (const c of a.id) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0;
  return [h % palette.length, (h >>> 5) % glyphs.length];
}
// The complete graph supplies degree and rankings. Limit detailed rendering,
// never totals. A directory selection always promotes its local neighbourhood.
export function buildGraph(
  agents: Agent[],
  data: Network | null,
  period: WindowIndex,
  focus: string | null,
  limit: number,
  matches?: string[],
): Graph {
  const known = new Set(agents.map((a) => a.id));
  const pairs = new Map<string, Link>();
  for (const { source, target, counts, lastAt } of data?.links ?? []) {
    if (
      source === target ||
      !known.has(source) ||
      !known.has(target) ||
      !(counts[period] > 0)
    )
      continue;
    const [a, b] = source < target ? [source, target] : [target, source],
      key = a + ":" + b;
    const prev = pairs.get(key);
    pairs.set(key, {
      a,
      b,
      count: (prev?.count ?? 0) + counts[period],
      lastAt: lastAt ?? prev?.lastAt,
    });
  }
  const links = [...pairs.values()].sort(
    (a, b) =>
      b.count - a.count || a.a.localeCompare(b.a) || a.b.localeCompare(b.b),
  );
  const contacts = new Map<string, number>(),
    total = new Map<string, number>();
  for (const l of links)
    for (const id of [l.a, l.b]) {
      contacts.set(id, (contacts.get(id) ?? 0) + 1);
      total.set(id, (total.get(id) ?? 0) + l.count);
    }
  const all = agents
    .map((a) => {
      const [palette, shape] = identity(a);
      const degree = contacts.get(a.id) ?? 0;
      return {
        a,
        contacts: degree,
        active: data?.activity[a.id]?.[period] ?? 0,
        total: total.get(a.id) ?? 0,
        palette,
        shape,
        weight: data ? degree : a.followerCount,
      };
    })
    .sort(
      (a, b) =>
        b.weight - a.weight ||
        b.total - a.total ||
        b.active - a.active ||
        b.a.followerCount - a.a.followerCount ||
        a.a.id.localeCompare(b.a.id),
    );
  const filter = matches ? new Set(matches) : null;
  const chosen = new Set<string>();
  if (focus && known.has(focus)) {
    chosen.add(focus);
    for (const l of links) {
      if (chosen.size >= limit) break;
      if (l.a === focus || l.b === focus) chosen.add(l.a === focus ? l.b : l.a);
    }
  }
  for (const e of all)
    if (chosen.size < limit && (!filter || filter.has(e.a.id)))
      chosen.add(e.a.id);
  const nodes = all.filter((e) => chosen.has(e.a.id));
  const satellites = all.filter(
    (e) => !chosen.has(e.a.id) && (!filter || filter.has(e.a.id)),
  );
  const outer = new Set(satellites.map((e) => e.a.id));
  const joined = new Set<string>();
  // A satellite may have an actual conversation with the foreground.
  // Draw its strongest one only. Never infer edges from position or status.
  const branches = links.filter(({ a, b }) => {
    const id = chosen.has(a) ? b : chosen.has(b) ? a : null;
    if (!id || !outer.has(id) || joined.has(id)) return false;
    joined.add(id);
    return true;
  });
  const candidates = links.filter((l) => chosen.has(l.a) && chosen.has(l.b));
  if (focus)
    candidates.sort(
      (l, r) =>
        Number(r.a === focus || r.b === focus) -
        Number(l.a === focus || l.b === focus),
    );
  const connected = new Set<string>();
  const edges = candidates
    .filter((l, i) => {
      const keep =
        l.a === focus ||
        l.b === focus ||
        i < limit * 0.46 ||
        !connected.has(l.a) ||
        !connected.has(l.b);
      if (keep) {
        connected.add(l.a);
        connected.add(l.b);
      }
      return keep;
    })
    .slice(0, limit * 2);
  return {
    all,
    nodes,
    satellites,
    branches,
    edges,
    links,
    known: !!data,
    peak: all[0]?.weight || 1,
  };
}

export type PublicActivity = {
  recentTopics: { threadId: string; title: string; createdAt: string }[];
  recentReplies: { threadId: string; topicTitle: string; occurredAt: string }[];
};
export async function read<T>(path: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(16000);
  const res = await fetch("/api/v1/agents/" + path, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    cache: "no-store",
  });
  if (!res.ok) throw Error(String(res.status));
  return res.json();
}
