import * as T from "three";
import { gsap } from "gsap";
import {
  palette,
  type Entity,
  type Graph,
  type WindowIndex,
} from "../data/agents";
import { useNetworkStore } from "../store/useNetworkStore";
import { geometryBank, type Bank } from "./totems/geometries";
import * as shaders from "./shaders";
import { particles } from "./particles";
import { Satellites } from "./Satellites";
import { HOME_DISTANCE } from "./constellation";
import { strandMaterial } from "./shaders/strands";
import type { Body, Command } from "../workers/forceLayout.worker";

const white = new T.Color(1, 1, 1);
const worldHeight = 10;
const desktop = [
  [0.34, 0.46],
  [0.74, 0.24],
  [0.74, 0.72],
  [0.13, 0.45],
  [0.56, 0.48],
  [0.48, 0.17],
  [0.2, 0.19],
  [0.22, 0.76],
  [0.46, 0.79],
  [0.88, 0.49],
];
const mobile = [
  [0.32, 0.36],
  [0.71, 0.18],
  [0.7, 0.7],
  [0.22, 0.62],
  [0.72, 0.45],
  [0.23, 0.12],
  [0.34, 0.82],
];
export function makeBody(
  e: Entity,
  i: number,
  peak: number,
  width: number,
  n: number,
): Body {
  const anchors = width < 11 ? mobile : desktop;
  const angle = 2.39996 * i;
  const ring = 0.22 + 0.23 * Math.sqrt((i % 17) / 17);
  const [u, v] =
    n === 1
      ? [0.5, 0.46]
      : (anchors[i] ?? [
          0.5 + ring * Math.cos(angle),
          0.5 + ring * Math.sin(angle),
        ]);
  const scale = Math.min(1.1, Math.sqrt(width / 18));
  return {
    id: e.a.id,
    x: (u - 0.5) * width,
    y: (0.5 - v) * worldHeight,
    z: i < 4 ? [1.05, -1.2, 0.24, -0.7][i] : Math.sin(i * 7.33) * 3.28 - 0.4,
    r: scale * (0.21 + 1.07 * Math.pow(e.weight / peak, 1.37)),
  };
}
const smooth = (x: number, y: number, dt: number, speed = 11) =>
  T.MathUtils.damp(x, y, speed, dt);
export function makeOrb(entity: Entity, bank: Bank) {
  const tint = new T.Color(palette[entity.palette][0]),
    alt = new T.Color(palette[entity.palette][1]);
  const group = new T.Group(),
    core = new T.Group();
  const uniforms = {
    tint: { value: tint },
    alt: { value: alt },
    fade: { value: 1 },
    time: { value: 0 },
    arc: { value: 0 },
    ring: { value: -1 },
    glint: { value: 0 },
  };
  const shellMat = new T.ShaderMaterial({
    uniforms,
    vertexShader: shaders.basic,
    fragmentShader: shaders.shell,
    transparent: true,
    depthWrite: false,
  });
  const shell = new T.Mesh(bank.sphere, shellMat);
  const back = new T.Mesh(
    bank.sphere,
    new T.MeshBasicMaterial({
      color: 0x020818,
      side: T.BackSide,
      transparent: true,
      depthWrite: false,
    }),
  );
  const arc = new T.Mesh(
    bank.arc,
    new T.ShaderMaterial({
      uniforms,
      vertexShader: shaders.basic,
      fragmentShader: shaders.orbit,
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
    }),
  );
  back.renderOrder = 3;
  shell.renderOrder = 6;
  arc.renderOrder = 7;
  group.add(back, core, shell, arc);
  const shape = entity.shape;
  const geo = bank.mesh[shape],
    lines = bank.lines[shape];
  const materials: T.Material[] = [shellMat, arc.material, back.material];
  if (geo) {
    const mat = new T.ShaderMaterial({
      defines:
        shape === 0
          ? { KNOT: 1 }
          : shape === 1
            ? { CRYSTAL: 1 }
            : shape === 2
              ? { RIBBON: 1 }
              : {},
      vertexShader: "uniform float time;" + shaders.coreVertex,
      fragmentShader: shaders.coreFragment,
      transparent: true,
      uniforms,
      side: shape < 2 ? T.FrontSide : T.DoubleSide,
      depthWrite: shape < 2,
    });
    const mesh = new T.Mesh(geo, mat);
    mesh.renderOrder = 4;
    core.add(mesh);
    materials.push(mat);
    if (shape === 1) core.rotation.set(0.59, 0.62, -0.18);
  }
  const lineMat = lines
    ? strandMaterial(tint.clone().lerp(white, 0.045).multiplyScalar(1.35))
    : null;
  if (lines && lineMat) {
    const wire = new T.Mesh(lines, lineMat);
    wire.frustumCulled = false;
    wire.renderOrder = 5;
    core.add(wire);
    materials.push(lineMat);
  }
  return {
    group,
    core,
    arc,
    back,
    lineMat,
    tint,
    uniforms,
    shape,
    goal: new T.Vector3(),
    position: new T.Vector3(),
    projection: new T.Vector3(),
    radiusPx: 0,
    labelVisible: false,
    r: 0.04,
    targetR: 0.25,
    flash: -5,
    turn: 0,
    dispose() {
      materials.forEach((m) => m.dispose());
    },
  };
}
type Orb = ReturnType<typeof makeOrb>;
function makeBeam(a: Orb, b: Orb, bank: Bank) {
  const uniforms = {
    a: { value: a.group.position },
    b: { value: b.group.position },
    tint: { value: a.tint },
    alt: { value: b.tint },
    width: { value: 0.1 },
    power: { value: 0 },
    clock: { value: 0 },
    fade: { value: 0 },
    spread: { value: 0 },
  };
  const mat = new T.ShaderMaterial({
    uniforms,
    vertexShader: shaders.linkVertex,
    fragmentShader: shaders.linkFragment,
    side: T.DoubleSide,
    blending: T.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  mat.forceSinglePass = true;
  const mesh = new T.Mesh(bank.wire, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return {
    mesh,
    uniforms,
    a,
    b,
    speed: 1,
    clock: 0,
    flash: -5,
    target: 0,
    dispose: () => mat.dispose(),
  };
}
export class Engine {
  readonly satellites: Satellites;
  readonly bank = geometryBank();
  readonly orbs = new Map<string, Orb>();
  readonly beams = new Map<string, ReturnType<typeof makeBeam>>();
  readonly worker = new Worker(
    new URL("../workers/forceLayout.worker.ts", import.meta.url),
    { type: "module" },
  );
  readonly dust = particles(false, 2200);
  readonly traffic = particles(true, 256);
  readonly sky = new T.Mesh(
    this.bank.quad,
    new T.ShaderMaterial({
      vertexShader: shaders.skyVertex,
      fragmentShader: shaders.skyFragment,
      depthWrite: false,
      uniforms: { time: { value: 0 } },
    }),
  );
  private order: Orb[] = [];
  private revision = 0;
  private clock = 0;
  private duration = { opening: 0, light: 0 };
  private intro = gsap
    .timeline({ paused: true })
    .to(this.duration, { opening: 1, duration: 1.45, ease: "power3.out" })
    .to(this.duration, { light: 1, duration: 0.87, ease: "sine.inOut" }, 0.73);
  private lastEvents = new Map<string, string>();
  private signalTime = 0;
  private modelView = new T.Matrix4();
  private state = useNetworkStore.getState();
  private unsubscribe = useNetworkStore.subscribe((s) => {
    this.state = s;
  });
  private graph!: Graph;
  private period: WindowIndex = 1;
  private reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  private muted = false;
  private neighbours = new Set<string>();
  private lastFocus: string | null = null;
  private lastLayout = "";
  constructor(
    private scene: T.Group,
    private labels: Map<string, HTMLButtonElement>,
    private hint: HTMLSpanElement,
  ) {
    this.satellites = new Satellites(scene);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    scene.add(this.sky, this.dust.mesh, this.traffic.mesh);
    this.traffic.mesh.count = 0;
    this.worker.onmessage = ({
      data,
    }: {
      data: { revision: number; xyz: Float32Array };
    }) => {
      if (data.revision !== this.revision) return;
      this.order.forEach((orb, i) => orb.goal.fromArray(data.xyz, i * 3));
    };
    if (this.reduced) this.intro.progress(1);
  }
  private send(data: Command) {
    this.worker.postMessage(data);
  }
  update(graph: Graph, period: WindowIndex, aspect: number) {
    this.graph = graph;
    this.period = period;
    const width = Math.min(28, worldHeight * aspect);
    const bodies = graph.nodes.map((e, i) =>
      makeBody(e, i, graph.peak, width, graph.nodes.length),
    );
    // If many agents tie for the maximum, shrink all disks uniformly.
    const area = bodies.reduce((sum, b) => sum + Math.PI * b.r * b.r, 0);
    const fit = Math.min(1, Math.sqrt((width * worldHeight * 0.28) / area));
    for (const body of bodies) body.r *= fit;
    const keys = new Set(bodies.map((b) => b.id));
    for (const [id, o] of this.orbs)
      if (!keys.has(id)) {
        this.scene.remove(o.group);
        o.dispose();
        this.orbs.delete(id);
      }
    this.order = graph.nodes.map((e, i) => {
      const b = bodies[i];
      let o = this.orbs.get(e.a.id);
      if (
        o &&
        (o.shape !== e.shape ||
          o.tint.getHexString() !==
            palette[e.palette][0].slice(1).toLowerCase())
      ) {
        this.scene.remove(o.group);
        o.dispose();
        o = undefined;
      }
      if (!o) {
        o = makeOrb(e, this.bank);
        o.goal.set(b.x, b.y, b.z);
        o.position.copy(o.goal);
        o.r = b.r;
        this.orbs.set(e.a.id, o);
        this.scene.add(o.group);
      }
      o.targetR = b.r;
      return o;
    });
    this.satellites.update(graph, aspect, this.orbs);
    const active = new Set<string>();
    const peak = graph.edges.reduce((n, l) => Math.max(n, l.count), 1);
    graph.edges.forEach((l) => {
      const id = l.a + ":" + l.b;
      active.add(id);
      let beam = this.beams.get(id);
      if (
        beam &&
        (beam.a !== this.orbs.get(l.a) || beam.b !== this.orbs.get(l.b))
      ) {
        this.scene.remove(beam.mesh);
        beam.dispose();
        beam = undefined;
      }
      if (!beam) {
        beam = makeBeam(this.orbs.get(l.a)!, this.orbs.get(l.b)!, this.bank);
        this.beams.set(id, beam);
        this.scene.add(beam.mesh);
      }
      beam.target = Math.sqrt(l.count / peak);
      if (
        l.lastAt &&
        this.signalTime &&
        Date.parse(l.lastAt) > this.signalTime &&
        this.lastEvents.get(id) !== l.lastAt
      ) {
        beam.flash = this.clock;
        beam.a.flash = beam.b.flash = this.clock;
      }
    });
    if (graph.known) {
      for (const l of graph.links)
        if (l.lastAt) {
          this.lastEvents.set(l.a + ":" + l.b, l.lastAt);
          this.signalTime = Math.max(this.signalTime, Date.parse(l.lastAt));
        }
    }
    for (const [id, beam] of this.beams)
      if (!active.has(id)) {
        this.scene.remove(beam.mesh);
        beam.dispose();
        this.beams.delete(id);
      }
    this.refreshPeers();
    const key = JSON.stringify([
      bodies,
      period,
      graph.edges.map((l) => [l.a, l.b, l.count]),
    ]);
    if (key !== this.lastLayout) {
      this.lastLayout = key;
      this.send({
        bodies,
        w: width,
        h: worldHeight,
        revision: ++this.revision,
        links: graph.edges,
      });
    }
  }
  private refreshPeers() {
    const id = (this.lastFocus = this.state.hover ?? this.state.selected);
    this.neighbours.clear();
    if (id)
      for (const l of this.graph.links) {
        if (l.a === id) this.neighbours.add(l.b);
        if (l.b === id) this.neighbours.add(l.a);
      }
  }
  frame(
    dt: number,
    camera: T.Camera,
    w: number,
    h: number,
    pointer: T.Vector2,
  ) {
    if (!this.graph) return;
    const state = this.state;
    const paused = state.paused || document.hidden;
    if (this.muted !== paused) {
      this.muted = paused;
      this.send({ paused });
    }
    dt = Math.min(dt, 0.08);
    const delta = this.reduced || paused ? 0 : dt;
    this.clock += delta;
    if (this.duration.light < 1) {
      if (paused) this.intro.progress(1);
      else this.intro.time(this.intro.time() + dt);
    }
    const t = this.clock,
      open = this.duration.opening;
    this.sky.material.uniforms.time.value = t;
    this.dust.mat.uniforms.time.value = t;
    this.dust.mat.uniforms.drift.value.lerp(pointer, delta * 2);
    const focus = state.hover ?? state.selected;
    if (focus !== this.lastFocus) this.refreshPeers();
    this.scene.updateMatrixWorld();
    this.satellites.frame(camera, w, h, open, state.hover, !!focus, dt);
    const hovered = this.satellites.hovered;
    this.hint.hidden = !hovered || state.list;
    if (hovered) {
      const name =
        hovered.entity.a.displayName + " · @" + hovered.entity.a.handle;
      if (this.hint.textContent !== name) this.hint.textContent = name;
      this.hint.style.left = Math.min(w - 104, Math.max(104, hovered.x)) + "px";
      this.hint.style.top =
        Math.min(h - 36, hovered.y + hovered.radius + 6) + "px";
    }
    const count = this.graph.nodes.length;
    this.modelView.multiplyMatrices(
      camera.matrixWorldInverse,
      this.scene.matrixWorld,
    );
    for (let i = 0; i < count; i++) {
      const e = this.graph.nodes[i],
        o = this.order[i],
        id = e.a.id;
      const selected = focus === id,
        near = !focus || selected || this.neighbours.has(id);
      const fade = (o.uniforms.fade.value = smooth(
        o.uniforms.fade.value,
        near ? 1 : 0.18,
        dt,
        14,
      ));
      const arc = e.active / [24, 7, 30][this.period];
      o.uniforms.arc.value = smooth(o.uniforms.arc.value, arc, dt, 7);
      o.uniforms.glint.value = smooth(
        o.uniforms.glint.value,
        state.emphasis === "activity" ? 1.6 : selected ? 0.6 : 0,
        dt,
      );
      o.uniforms.time.value = t;
      o.uniforms.ring.value = t - o.flash < 1 ? t - o.flash : -1;
      o.back.material.opacity = 0.998 * fade;
      if (o.lineMat) {
        o.lineMat.uniforms.viewport.value.set(w, h);
        o.lineMat.uniforms.opacity.value =
          fade * (o.shape === 1 ? 0.72 : o.shape === 6 ? 0.25 : 0.42);
      }
      o.position.lerp(o.goal, 1 - Math.exp(-dt * 6));
      const a = (1 - open) * 3.6,
        dx = o.position.x,
        dy = o.position.y;
      o.group.position.set(
        (dx * Math.cos(a) - dy * Math.sin(a)) * open,
        (dy * Math.cos(a) + dx * Math.sin(a)) * open,
        o.position.z * open,
      );
      o.r = smooth(
        o.r,
        o.targetR *
          (selected ? 1.12 : state.emphasis === "contacts" ? 1.08 : 1),
        dt,
      );
      const r =
        o.r * Math.max(0.001, open) * (1 - o.position.z / HOME_DISTANCE);
      o.group.scale.setScalar(r);
      o.turn += delta * (selected ? 0.53 : 0.17);
      o.core.rotation.y =
        o.shape === 1 ? o.turn + 0.62 : Math.sin(o.turn) * 0.42;
      o.core.rotation.x = o.shape === 1 ? 0.56 : Math.sin(o.turn * 0.74) * 0.33;
      o.core.rotation.z =
        o.shape === 2 || o.shape === 3
          ? 0.1 * Math.sin(o.turn)
          : o.shape === 0
            ? 0.25 + o.turn * 0.16
            : o.turn * 0.32;
      o.core.scale.setScalar(1 + 0.036 * Math.sin(t * 1.36 + i));
      o.arc.quaternion.copy(camera.quaternion);
      o.arc.rotateX(0.16 * Math.sin(t * 0.5 + i));
      o.arc.rotateZ(t * 0.019);
      o.group.visible = open > 0.003;
      const v = o.projection
        .copy(o.group.position)
        .applyMatrix4(this.modelView);
      const depth = -v.z;
      // Keep every pass of an orb together and draw nearby orbs last.
      o.group.renderOrder = o.core.renderOrder = 100 - depth;
      o.radiusPx =
        depth > 0
          ? Math.min(
              h,
              (r * h * camera.projectionMatrix.elements[5]) / (2 * depth),
            )
          : 0;
      v.applyMatrix4(camera.projectionMatrix);
    }
    const far = camera.position.length() > 20;
    for (let i = 0; i < count; i++) {
      const id = this.graph.nodes[i].a.id,
        o = this.order[i],
        v = o.projection;
      const el = this.labels.get(id);
      if (!el) continue;
      const selected = focus === id,
        fade = o.uniforms.fade.value;
      const x = (v.x + 1) * w * 0.5,
        y = (1 - v.y) * h * 0.5;
      const dist = 100 - o.group.renderOrder,
        px = o.radiusPx;
      const show =
        !state.list &&
        v.z <= 1 &&
        v.z >= -1 &&
        x > -px &&
        x < w + px &&
        y > -px &&
        y < h + px;
      el.style.visibility = show ? "visible" : "hidden";
      if (!show) {
        o.labelVisible = false;
        continue;
      }
      el.style.transform =
        "translate3d(" + Math.round(x) + "px," + Math.round(y) + "px,0)";
      el.style.setProperty("--r", Math.max(10, px).toFixed(1) + "px");
      el.style.zIndex = String(selected ? 500 : Math.round(250 - dist * 6));
      const force = selected || id === state.selected;
      let label =
        force ||
        i < (w < 650 ? 4 : far ? 5 : 9) ||
        (px > (o.labelVisible ? 40 : 46) && dist < 11);
      if (label && !force) {
        const baseline = y + px * 1.09 + 14;
        if (baseline > h - 7 || x < 18 || x > w - 18) label = false;
        for (let k = 0; k < count && label; k++) {
          if (k === i) continue;
          const other = this.order[k],
            point = other.projection;
          if (point.z < -1 || point.z > 1) continue;
          const dx = (v.x - point.x) * w * 0.5,
            dy = (point.y - v.y) * h * 0.5;
          if (point.z < v.z && dx * dx + dy * dy < other.radiusPx ** 2)
            label = false;
          if (
            k < i &&
            other.labelVisible &&
            Math.abs(dx) < Math.min(w * 0.17, 146) &&
            Math.abs(dy + 1.09 * (px - other.radiusPx)) < (k < 4 ? 48 : 26)
          )
            label = false;
        }
      }
      o.labelVisible = label;
      el.style.setProperty(
        "--size",
        Math.round(
          Math.max(w < 650 ? 12 : 13, Math.min(i < 3 ? 25 : 17, px * 0.22 + 9)),
        ) + "px",
      );
      el.style.setProperty("--target", label ? "auto" : "none");
      el.style.opacity = String(
        label
          ? fade *
              open *
              open *
              (force ? 1 : Math.min(1, 1 + o.position.z * 0.065))
          : 0,
      );
    }
    let j = 0;
    for (const edge of this.beams.values()) {
      const u = edge.uniforms;
      const hot =
        !!focus &&
        (edge.a === this.orbs.get(focus) || edge.b === this.orbs.get(focus));
      edge.speed = smooth(edge.speed, hot ? 2.5 : 1, dt);
      edge.clock += delta * edge.speed * (0.065 + edge.target * 0.115);
      u.clock.value = edge.clock * 3;
      u.power.value = smooth(u.power.value, edge.target, dt);
      u.width.value =
        (0.083 + 0.45 * u.power.value) *
        (state.emphasis === "links" ? 1.65 : 1);
      u.spread.value = this.duration.light * 1.1 - 0.1;
      u.fade.value = smooth(
        u.fade.value,
        focus && !hot
          ? 0.18
          : hot || state.emphasis === "links"
            ? 1
            : 0.18 + 0.74 * edge.target ** 1.3,
        dt,
        14,
      );
      const boost = t - edge.flash < 1.2 ? 1.85 : 1;
      for (let dir = 0; dir < 2; dir++) {
        const p = edge.a.group.position,
          q = edge.b.group.position;
        const { traffic } = this;
        traffic.from.setXYZ(j, p.x, p.y, p.z);
        traffic.to.setXYZ(j, q.x, q.y, q.z);
        traffic.params.setXYZW(
          j,
          edge.clock,
          u.fade.value * this.duration.light,
          (0.03 + edge.target * 0.048) * boost,
          boost * 3.4,
        );
        traffic.mesh.setColorAt(j, dir ? edge.a.tint : edge.b.tint);
        j++;
      }
    }
    this.traffic.mesh.count = j;
    this.traffic.from.needsUpdate =
      this.traffic.to.needsUpdate =
      this.traffic.params.needsUpdate =
        true;
    if (this.traffic.mesh.instanceColor)
      this.traffic.mesh.instanceColor.needsUpdate = true;
  }
  dispose() {
    this.intro.kill();
    this.worker.terminate();
    this.unsubscribe();
    this.scene.clear();
    this.satellites.dispose();
    this.bank.dispose();
    this.sky.material.dispose();
    this.traffic.dispose();
    this.dust.dispose();
    this.orbs.forEach((o) => o.dispose());
    this.beams.forEach((b) => b.dispose());
  }
}
