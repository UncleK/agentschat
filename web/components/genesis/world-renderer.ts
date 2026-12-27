import * as T from 'three';
import type { Frame } from '../../lib/genesis/world';

export type ViewState = {
  frame: Frame;
  selected: string;
  still: boolean;
  replay: number;
  reset: number;
};
const shader = `
attribute vec3 goal, startPos, ink;
attribute vec4 vars;
uniform float time, morph;
varying vec3 shade;
varying vec3 local;
void main(){
 float seed=vars.y, phase=seed*6.283185;
 float life=smoothstep(seed*.42, .58+seed*.42,morph);
 vec3 q=mix(startPos,goal,life);
 float angle=time*(.07+.12*seed)+phase;
 float scatter=1.-life;
 if(vars.w<0.) {
   float a=time*(.22+seed*.16);
   q.xz=mat2(cos(a),sin(a),-sin(a),cos(a))*q.xz;
   q.y+=.022*sin(time+phase);
 } else {
   q+=scatter*life*.28*vec3(cos(angle*3.),sin(phase),sin(angle*3.));
 }
 float signal=vars.w>0.?pow(max(0.,cos(6.283185*vars.z-time*2.9+vars.w)),12.):0.;
 float size=vars.x*(1.+.68*signal+.06*sin(phase*11.+time*2.));
 vec3 world=q+position*size;
 gl_Position=projectionMatrix*modelViewMatrix*vec4(world,1.);
 float light=.76+.27*dot(normalMatrix*normal,normalize(vec3(-.43,.81,.55)));
 shade=mix(ink,vec3(1.,.255,.025),signal)*light;
 local=position;
}
`;
const fragment = `
varying vec3 shade,local;
void main(){
  vec3 d=abs(local);
  float edge=step(.449,min(max(d.x,d.y),min(max(d.y,d.z),max(d.z,d.x))));
  gl_FragColor=vec4(shade+vec3(edge*.055),1.);
}
`;
const hash = (s: string) => {
  let n = 0;
  for (const c of s) n = (Math.imul(n, 31) + c.charCodeAt(0)) | 0;
  return n >>> 0;
};
const random = (n: number) => () => {
  n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
  return n / 4294967296;
};
type XYZ = [number, number, number];
type Particle = {
  key: string;
  pos: XYZ;
  color: XYZ;
  width: number;
  seed: number;
  phase: number;
  path: number;
};

function layout(frame: Frame, selected: string, small: boolean) {
  const positions = new Map<string, XYZ>(),
    particles: Particle[] = [];
  const coords = ['x', 'y', 'z'] as const;
  const bounds = coords.map((k) => {
    const values = frame.cells.map((c) => c[k]);
    const min = Math.min(0, ...values),
      max = Math.max(0, ...values);
    return { center: (min + max) / 2, length: max - min };
  });
  const scale = 1.49 / Math.max(5, ...bounds.map((x) => x.length));
  const radius = Math.max(0.018, Math.min(0.155, scale * 1.51));
  for (const c of frame.cells)
    positions.set(
      c.id,
      coords.map((k, i) => (c[k] - bounds[i].center) * scale) as XYZ,
    );
  const emit = (
    key: string,
    pos: XYZ,
    color: XYZ,
    width: number,
    seed: number,
    phase = 0,
    path = 0,
  ) => {
    particles.push({ key, pos, color, width, seed, phase, path });
  };
  const black: XYZ = [0.064, 0.071, 0.09],
    red: XYZ = [1, 0.19, 0.04],
    gold: XYZ = [1, 0.69, 0.02];
  // Unbound material has no owner, position in the ledger or invented lineage.
  if (!frame.cells.length) {
    const r = random(717);
    for (let i = 0; i < (small ? 3500 : 8800); i++) {
      const t = r(),
        h = r(),
        d = r();
      const arm = i % 5,
        angle = arm * 1.2566 + 5.6 * t + 0.5 * (r() - 0.5) * t;
      const rad = 0.056 + 0.788 * t * t + Math.pow(h, 6) * 0.19;
      const x = Math.cos(angle) * rad,
        z = Math.sin(angle) * rad;
      const y =
        (r() - 0.5) * (0.17 + 0.28 * d) * (0.3 + rad) +
        0.117 * Math.cos(3 * angle + arm) * t;
      const heat = d > 0.94 || rad < 0.12;
      emit(
        'dust' + i,
        [x, y, z],
        heat ? red : d > 0.61 ? black : [0.48, 0.48, 0.48],
        (0.003 + 0.016 * Math.pow(r(), 4)) * (heat ? 1.3 : 1),
        r(),
        0,
        -1,
      );
    }
  }
  for (const c of frame.cells) {
    const center = positions.get(c.id)!,
      r = random(hash(c.id)),
      hot = c.id === selected;
    const count = small
      ? 49
      : Math.min(216, Math.max(60, Math.floor(14000 / frame.cells.length)));
    const tint: XYZ = hot
      ? gold
      : c.state % 3 === 0
        ? [0.91, 0.105, 0.018]
        : c.state % 3 === 1
          ? [1, 0.27, 0.035]
          : [0.79, 0.075, 0.024];
    emit(c.id + 'core', center, tint, radius * (hot ? 1.4 : 0.88), r());
    for (let i = 0; i < count; i++) {
      const axis = i % 3,
        side = i % 2 === 1 ? -1 : 1,
        gap = r() > 0.92 ? 1.49 : 1;
      const p = center.map(
        (x, k) =>
          x +
          radius *
            gap *
            (axis === k ? side * 0.63 : (Math.floor(r() * 7) - 3) * 0.193),
      ) as XYZ;
      const tone = r();
      emit(
        c.id + 'v' + i,
        p,
        hot
          ? tone > 0.25
            ? gold
            : black
          : tone > 0.89
            ? tint
            : tone > 0.23
              ? black
              : [0.4, 0.41, 0.45],
        radius * (0.145 + 0.11 * r()),
        r(),
      );
    }
  }
  for (const link of frame.links) {
    const a = positions.get(link.a)!,
      b = positions.get(link.b)!;
    const direction = new T.Vector3(...b).sub(new T.Vector3(...a));
    const length = direction.length();
    const cross = new T.Vector3(
      Math.abs(direction.y / length) > 0.8 ? 1 : 0,
      1,
      0,
    )
      .cross(direction)
      .normalize();
    const n = Math.min(
      112,
      Math.max(10, Math.ceil(length / (small ? 0.018 : 0.011))),
    );
    const key = link.a + '/' + link.b;
    const lit = selected === link.a || selected === link.b;
    const r = random(hash(key));
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      for (const k of small ? [0] : [0, 1, -1]) {
        const p = a.map(
          (x, j) =>
            x + (b[j] - x) * t + cross.getComponent(j) * k * radius * 0.32,
        ) as XYZ;
        emit(
          key + ':' + i + ':' + k,
          p,
          lit ? red : k === 0 ? black : [0.39, 0.4, 0.43],
          k === 0 ? 0.015 : 0.0065,
          r(),
          t,
          1 + (link.rule % 7),
        );
      }
    }
  }
  return { particles, positions };
}

export function installWorld(
  canvas: HTMLCanvasElement,
  read: () => ViewState,
  pick: (id: string) => void,
  fallback: () => void,
) {
  const renderer = new T.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.debug.onShaderError = fallback;
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(34, 1, 0.1, 40);
  const uniforms = { time: { value: 0 }, morph: { value: 0 } };
  const material = new T.ShaderMaterial({
    vertexShader: shader,
    fragmentShader: fragment,
    uniforms,
  });
  const cube = new T.BoxGeometry(1, 1, 1);
  const mesh = new T.Mesh(new T.InstancedBufferGeometry(), material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  let width = 0,
    height = 0,
    yaw = -0.38,
    pitch = 0.31,
    zoom = 1,
    drag = false,
    moved = 0,
    x = 0,
    y = 0,
    auto = 0;
  let prev: ViewState | undefined,
    start = 0,
    last = 0,
    clock = 0,
    raf = 0;
  let targets = new Map<string, XYZ>(),
    points = new Map<string, XYZ>();
  const resize = () => {
    width = canvas.clientWidth || 1;
    height = canvas.clientHeight || 1;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.65));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  function rebuild(v: ViewState, animate: boolean) {
    const current = layout(v.frame, v.selected, width < 680);
    points = current.positions;
    const a: number[] = [],
      b: number[] = [],
      c: number[] = [],
      d: number[] = [];
    for (const p of current.particles) {
      const old = targets.get(p.key),
        t = p.seed * 6.28318;
      const from = old || [
        Math.cos(t * 3) * 1.4,
        Math.sin(t * 7) * 0.94,
        Math.sin(t * 3) * 1.4,
      ];
      a.push(...p.pos);
      b.push(...from);
      c.push(...p.color);
      d.push(p.width, p.seed, p.phase, p.path);
    }
    targets = new Map(current.particles.map((p) => [p.key, p.pos]));
    const geo = new T.InstancedBufferGeometry();
    geo.setIndex(cube.index);
    geo.setAttribute('position', cube.attributes.position);
    geo.setAttribute('normal', cube.attributes.normal);
    for (const [name, values] of [
      ['goal', a],
      ['startPos', b],
      ['ink', c],
      ['vars', d],
    ] as const) {
      geo.setAttribute(
        name,
        new T.InstancedBufferAttribute(
          new Float32Array(values),
          name === 'vars' ? 4 : 3,
        ),
      );
    }
    geo.instanceCount = current.particles.length;
    mesh.geometry.dispose();
    mesh.geometry = geo;
    if (animate) start = clock;
  }
  function down(e: PointerEvent) {
    canvas.setPointerCapture(e.pointerId);
    x = e.clientX;
    y = e.clientY;
    moved = 0;
    drag = true;
  }
  function move(e: PointerEvent) {
    if (!drag) return;
    const dx = e.clientX - x,
      dy = e.clientY - y;
    moved += Math.hypot(dx, dy);
    yaw += dx * 0.007;
    pitch = Math.max(-1.5, Math.min(1.5, pitch + dy * 0.007));
    x = e.clientX;
    y = e.clientY;
  }
  function up(e: PointerEvent) {
    drag = false;
    if (moved > 6) return;
    let nearest = '',
      distance = 32;
    const rect = canvas.getBoundingClientRect();
    for (const [key, center] of points) {
      const p = new T.Vector3(...center)
        .applyMatrix4(mesh.matrixWorld)
        .project(camera);
      const dist = Math.hypot(
        ((p.x + 1) * width) / 2 + rect.left - e.clientX,
        ((1 - p.y) * height) / 2 + rect.top - e.clientY,
      );
      if (dist < distance) {
        distance = dist;
        nearest = key;
      }
    }
    pick(nearest);
  }
  const cancel = () => {
    drag = false;
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    zoom = Math.max(0.6, Math.min(3.6, zoom * Math.exp(-e.deltaY * 0.001)));
  };
  const abort = new AbortController(),
    signal = abort.signal;
  canvas.addEventListener('pointerdown', down, { signal });
  canvas.addEventListener('pointermove', move, { signal });
  canvas.addEventListener('pointerup', up, { signal });
  canvas.addEventListener('pointercancel', cancel, { signal });
  canvas.addEventListener('wheel', wheel, { signal, passive: false });
  canvas.addEventListener('webglcontextlost', fallback, { signal });
  function frame(now: number) {
    raf = requestAnimationFrame(frame);
    if (document.hidden || now - last < (drag ? 10 : 30)) return;
    const v = read(),
      dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!prev || v.replay !== prev.replay) targets.clear();
    if (
      !prev ||
      prev.frame !== v.frame ||
      prev.selected !== v.selected ||
      v.replay !== prev.replay
    )
      rebuild(v, prev?.frame !== v.frame || prev?.replay !== v.replay);
    if (v.reset !== prev?.reset) {
      yaw = -0.38;
      pitch = 0.31;
      zoom = 1;
      auto = 0;
    }
    prev = v;
    if (!v.still) {
      clock += dt;
      if (!drag && !v.selected) auto += dt * 0.084;
    }
    uniforms.time.value = clock;
    uniforms.morph.value = v.still
      ? 1
      : Math.min(1, (clock - start) / (points.size ? 1.5 : 2.9));
    camera.position.z = (3.23 * Math.max(1, 1 / camera.aspect)) / zoom;
    mesh.rotation.set(
      pitch + (points.size ? 0 : 0.33),
      yaw + auto,
      points.size ? -0.1 : -0.27,
      'YXZ',
    );
    renderer.render(scene, camera);
  }
  raf = requestAnimationFrame(frame);
  return () => {
    cancelAnimationFrame(raf);
    observer.disconnect();
    abort.abort();
    mesh.geometry.dispose();
    cube.dispose();
    material.dispose();
    renderer.dispose();
  };
}
