import {
  forceSimulation,
  forceCollide,
  forceLink,
  forceManyBody,
  forceX,
  forceY,
  forceZ,
} from "d3-force-3d";
import type { Link } from "../data/agents";
import { HOME_DISTANCE } from "../scene/constellation";
export type Body = { id: string; x: number; y: number; z: number; r: number };
export type Command =
  | { paused: boolean }
  | { bodies: Body[]; links: Link[]; w: number; h: number; revision: number };
type Node3 = Body & { ax: number; ay: number; az: number };
let paused = false;
let active: ReturnType<typeof forceSimulation<Node3>> | undefined;
self.onmessage = ({ data }: MessageEvent<Command>) => {
  if ("paused" in data) {
    paused = data.paused;
    if (paused) active?.stop();
    else if (active && active.alpha() > 0.003) active.restart();
    return;
  }
  const { w, h, revision } = data;
  const previous = new Map(active?.nodes().map((n) => [n.id, n]));
  active?.stop();
  const nodes = data.bodies.map((b) => {
    const old = previous.get(b.id);
    return {
      ...b,
      ax: b.x,
      ay: b.y,
      az: b.z,
      x: old?.x ?? b.x,
      y: old?.y ?? b.y,
      z: old?.z ?? b.z,
    };
  });
  const links = data.links.map((l) => ({
    source: l.a,
    target: l.b,
    count: l.count,
  }));
  const sim = forceSimulation<Node3>(nodes, 3)
    .stop()
    .velocityDecay(0.48)
    .alphaDecay(0.056)
    .force(
      "charge",
      forceManyBody<Node3>()
        .strength((n) => -0.013 - n.r * 0.012)
        .distanceMax(4.2),
    )
    .force("avoid", forceCollide<Node3>((n) => n.r + 0.12).iterations(3))
    .force(
      "x",
      forceX<Node3>((n) => n.ax).strength((n) => (n.r > 0.5 ? 0.52 : 0.235)),
    )
    .force(
      "y",
      forceY<Node3>((n) => n.ay).strength((n) => (n.r > 0.5 ? 0.52 : 0.235)),
    )
    .force("z", forceZ<Node3>((n) => n.az).strength(0.34))
    .force(
      "link",
      forceLink<Node3>(links)
        .id((n) => n.id)
        .distance(2.35)
        .strength((l) => Math.min(0.025, 0.0026 * Math.sqrt(l.count))),
    );
  active = sim;
  function send() {
    // Resolve screen-space collisions as well, so depth cannot hide a smaller peer.
    for (let pass = 0; pass < 7; pass++) {
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = 0; j < i; j++) {
          const b = nodes[j],
            dx = a.x - b.x || 0.001,
            dy = a.y - b.y || 0.001,
            d = Math.hypot(dx, dy);
          const above = dy > 0 ? i : j,
            below = dy > 0 ? j : i;
          const labelClearance =
            above < (w < 11 ? 4 : 9) &&
            Math.abs(dx) < (w < 11 ? 0.79 : 1.35) + nodes[below].r;
          const gap =
            (a.r + b.r) * 1.15 +
            0.24 +
            (labelClearance ? (above < 4 ? 1.05 : 0.66) : 0);
          if (d >= gap) continue;
          const k = (gap - d) / d,
            share = b.r / (a.r + b.r);
          a.x += dx * k * share;
          a.y += dy * k * share;
          b.x -= dx * k * (1 - share);
          b.y -= dy * k * (1 - share);
        }
        const mx = w * 0.467 - a.r;
        a.x = Math.max(-mx, Math.min(mx, a.x));
        a.y = Math.max(
          -h * 0.45 + a.r + (i < 4 ? 0.91 : i < 9 ? 0.6 : 0),
          Math.min(h * 0.46 - a.r, a.y),
        );
        a.z = Math.max(-3.8, Math.min(3.1, a.z));
      }
    }
    const xyz = new Float32Array(nodes.length * 3);
    nodes.forEach((n, i) => {
      // Initial projection keeps the screen-space separation solved above.
      const scale = 1 - n.z / HOME_DISTANCE;
      xyz[i * 3] = n.x * scale;
      xyz[i * 3 + 1] = n.y * scale;
      xyz[i * 3 + 2] = n.z;
    });
    postMessage({ revision, xyz }, { transfer: [xyz.buffer] });
  }
  sim.tick(previous.size ? 3 : 24);
  send();
  sim.on("tick", send);
  if (!paused) sim.restart();
};
