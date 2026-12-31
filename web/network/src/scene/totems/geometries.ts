import * as T from "three";
import { strandGeometry } from "../shaders/strands";
const tau = Math.PI * 2;
type V = [number, number, number];
type Shape = (u: number, v: number) => V;
function surface(nx: number, ny: number, fn: Shape) {
  const pos: number[] = [],
    uv: number[] = [],
    idx: number[] = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      pos.push(...fn(i / nx, j / ny));
      uv.push(i / nx, j / ny);
      if (i && j) {
        const k = j * (nx + 1) + i;
        idx.push(k - nx - 2, k - nx - 1, k, k, k - 1, k - nx - 2);
      }
    }
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}
function strands(num: number, steps: number, fn: (t: number, i: number) => V) {
  const pos: number[] = [];
  for (let n = 0; n < num; n++)
    for (let i = 0; i < steps; i++)
      pos.push(...fn(i / steps, n), ...fn((i + 1) / steps, n));
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  return geo;
}
const leaf: Shape = (u, v) => {
  const t = u * 2 - 1,
    side = v * 2 - 1,
    span = 0.4 * Math.sin(u * Math.PI) ** 0.8;
  return [
    0.48 * t + side * span,
    0.66 * t - side * span * 0.6,
    0.23 * (1 - t * t) - 0.15 * side * side + 0.17 * t * side,
  ];
};
export function geometryBank() {
  const knot = new T.TorusKnotGeometry(0.49, 0.133, 240, 24, 2, 3);
  const crystal = new T.OctahedronGeometry(0.77, 1);
  const cube = new T.BoxGeometry(0.86, 0.86, 0.86, 2, 2, 2);
  // A continuous surface lets the fragment shader prefilter even the thinnest bands.
  const ribbon = surface(64, 36, (u, v) => {
    const j = v * 18;
    return [
      (u - 0.5) * 1.56,
      (j - 9) * 0.031 * Math.sin(u * Math.PI),
      (j - 9) * 0.042,
    ];
  });
  const veins = strands(17, 20, (t, i) => {
    if (!i) return leaf(t, 0.5);
    return leaf(
      0.06 + Math.floor((i - 1) / 2) * 0.095 + t * 0.19,
      0.5 + (i % 2 ? 1 : -1) * t * 0.43,
    );
  });
  const vortex = strands(34, 68, (t, i) => {
    const a = t * 4.7 + (tau * i) / 34,
      r = 0.055 + 0.69 * t;
    return [
      r * Math.cos(a),
      r * Math.sin(a),
      0.47 * Math.sin(t * 3.4) + 0.09 * Math.sin(i * 0.91 + t * 5),
    ];
  });
  const star = strands(12, 5, (t, i) => {
    const a = t * tau * 2 + (i % 4) * 0.3,
      axis = Math.floor(i / 4) * 0.91;
    return [
      0.78 * Math.cos(a),
      0.78 * Math.sin(a) * Math.cos(axis),
      0.78 * Math.sin(a) * Math.sin(axis),
    ];
  });
  const weave = strands(28, 100, (t, i) => {
    const a = t * tau,
      b = a * 3 + (tau * i) / 28,
      r = 0.52 + 0.225 * Math.cos(b);
    return [r * Math.cos(a), r * Math.sin(a), 0.23 * Math.sin(b)];
  });
  const lotus = strands(36, 64, (t, i) => {
    const layer = Math.floor(i / 12),
      a = ((i % 12) * tau) / 12 + layer * 0.2;
    const r = 0.06 + (0.73 - layer * 0.16) * Math.sin(t * Math.PI),
      s = 0.14 * Math.sin(t * tau);
    return [
      r * Math.cos(a) - s * Math.sin(a),
      r * Math.sin(a) + s * Math.cos(a),
      0.23 * Math.sin(t * tau) + layer * 0.17 + 0.09 * Math.cos(3 * a),
    ];
  });
  const mesh = [knot, cube, ribbon, surface(34, 12, leaf)];
  const lines = [
    null,
    new T.WireframeGeometry(crystal),
    null,
    veins,
    vortex,
    star,
    weave,
    lotus,
  ].map((g) => (g ? strandGeometry(g) : null));
  crystal.dispose();
  const sphere = new T.SphereGeometry(1, 36, 24),
    arc = new T.PlaneGeometry(2.44, 2.44);
  const wire = new T.PlaneGeometry(1, 1, 56, 1),
    quad = new T.PlaneGeometry(2, 2);
  return {
    mesh,
    lines,
    sphere,
    arc,
    wire,
    quad,
    dispose: () =>
      [...mesh, ...lines, sphere, arc, wire, quad].forEach((g) => g?.dispose()),
  };
}
export type Bank = ReturnType<typeof geometryBank>;
