import * as T from 'three';

// Cell positions, edge struts and conduit samples share one 3D lattice.
// The shader reconstructs any instant, including backwards travel, without CPU sprite sorting.
const vertex = `
attribute vec3 home;
attribute vec4 dims;
attribute vec4 seed;
uniform float t, fill, split, fork, selectedLayer, hover, emphasis, motion, pulse, form, signalOn;
uniform vec3 targetOffset;
uniform vec2 cursor;
varying vec3 normalV, local, tint;
varying float heat, fog, dust;
void main(){
 vec3 p=home;
 float layer=seed.w;
 float hot=step(0.5,dims.w);
 float line=step(1.5,dims.w);
 hot*=1.-line;
 dust=step(2.5,dims.w);

 float angle=seed.y*6.283185;
 float phase=t*.57+angle;
 float delay=.14+.07*seed.z+.16*(home.y+.5)+.166*hot;
 float a=smoothstep(delay,delay+.444,fill);
 float selected=1.-smoothstep(.02,.15,abs(selectedLayer-layer));
 float spread=1.-a;
 float trigger=pulse*hot;
 spread=max(spread,trigger*(.48+.46*seed.x));
 // Each stream has a finite cross section, a leading edge and a delayed tail.
 float theta=seed.x*6.283185+fill*6.1+seed.z*.04;
 float strand=seed.y*6.283185;
 float width=.027+.051*pow(seed.z,4.);
 float radius=.52+.218*cos(theta*3.+fill*4.)+width*cos(strand);
 vec3 eddy=vec3(cos(theta*2.)*radius,.78*sin(theta*2.)*radius,.30*sin(theta*3.+fill*4.));
 eddy.y+=width*sin(strand)+.05*sin(5.*theta+fill*8.);
 eddy+=home*(.015+.085*seed.z);
 eddy.x+=.09*sin(3.*theta)+.075;
 eddy.xy=mat2(.94,.342,-.342,.94)*eddy.xy;
 p+=home*.075*sin(13.*spread)*exp(-5.*spread);
 p.x+=(.065*sin(layer*36.+form*1.6)*(.3+abs(layer))+.026*form*layer)*(1.-hot);
 p.z+=.07*cos(form*1.8+layer*6.)*(1.-hot);
 p.y*=1.+.08*form;
 p.y+=layer*(split*.29+.0035*sin(t*1.2+layer*6.)*motion);
 p.z+=hot*split*.16;
 p.x+=(1.-hot)*split*sign(home.x)*.12;
 p.x+=.03*sin(phase)*dust*motion;
 p+=dust*vec3(.08*cos(phase),.037*sin(phase*1.6),.05*sin(phase))*motion;
 vec4 mv=modelViewMatrix*vec4(p,1.);
 vec4 flow=viewMatrix*vec4(eddy,1.);
 mv=mix(mv,flow,pow(spread,.9));
 mv.x+=.16*sin(3.14159*spread)*cos(theta+fill*7.);
 mv.z+=.42*sin(3.14159*spread)*sin(theta+fill*7.);
 mv.xyz=mv.xyz*(1.-fork)+targetOffset;
 vec4 ndc=projectionMatrix*mv;
 vec2 diff=ndc.xy/ndc.w-cursor;
 float f=(1.-smoothstep(.0,.245,length(diff)))*hover*(1.-line);
 mv.xy+=normalize(diff+vec2(.0001))*f*(.045+.074*seed.x);
 mv.z+=f*.11*seed.y;
 float size=(1.-spread*.65)*(1.-fork)*(1.-hot*(1.-signalOn));
 size*=mix(1.,smoothstep(.61,.97,a),line*(1.-dust));
 vec3 shape=mix(dims.xyz,vec3(.008+seed.z*.008),smoothstep(.015,.38,spread));
 vec3 v=position*shape*size;
 float rot=(spread*9.+f)*seed.z;
 v.xy=mat2(cos(rot),-sin(rot),sin(rot),cos(rot))*v.xy;
 mv.xyz+=mat3(modelViewMatrix)*v;
 gl_Position=projectionMatrix*mv;
 normalV=normalMatrix*normal;
 local=position;
 float b=.035+.16*pow(seed.z,5.)+.014*seed.y;
 heat=max(hot*signalOn,selected*emphasis*.7*(1.-line));
 tint=mix(vec3(b,b*1.02,b*1.10),vec3(.95,.047,.012),heat);
 tint+=signalOn*vec3(.6,.075,.006)*max(0.,1.-length(home-vec3(0.,0.,.1))*4.2);
 tint+=signalOn*vec3(.9,.2,.02)*hot*pow(max(0.,sin(19.*home.y+home.x*7.-t*2.3)),8.)*motion;
 fog=smoothstep(.05,1.4,-mv.z-cameraPosition.z)*.76+spread*.13;
}
`;
const fragment = `
varying vec3 normalV, local, tint;
varying float heat,fog,dust;
void main(){
 vec3 n=normalize(normalV);
 float light=dot(n,normalize(vec3(-.45,.86,.35)));
 vec3 d=abs(local);
 float edge=max(min(d.x,d.y),min(max(d.x,d.y),d.z));
 vec3 c=tint*(.45+.83*max(0.,light))+.026*max(0.,n.y);
 c+=vec3(.17,.18,.21)*smoothstep(.466,.5,edge)*max(.13,light);
 c+=heat*vec3(.41,.008,0.);
 gl_FragColor=vec4(mix(c,vec3(.97,.967,.94),clamp(fog,0.,1.)),1.);
}`;

function lattice(low: boolean) {
  let state = 1759;
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  const pos: number[] = [],
    dim: number[] = [],
    seeds: number[] = [];
  function box(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    k = 0,
  ) {
    pos.push(x, y, z);
    dim.push(w, h, d, k);
    seeds.push(random(), random(), random(), Math.round(y * 4) * 0.25);
  }
  // offset terraces separated by deep voids. Facades have three levels of detail.
  for (let i = -11; i <= 11; i++) {
    const y = i * 0.042,
      width = 0.21 + 0.122 * Math.cos(i * 0.49) + random() * 0.081,
      depth = 0.21 + random() * 0.145;
    const skew = Math.sin(i * 0.46) * 0.071 + i * 0.008;
    const h = 0.019 + random() * 0.017;
    for (let side = -1; side <= 1; side += 2) {
      const cut = (Math.abs(i) < 5 ? 0.081 : 0.018) + random() * 0.05;
      const w = Math.max(0.04, width - cut + (side === 1 ? 0.026 : 0));
      const center = skew + side * (cut + w * 0.5);
      const tip = depth * (0.65 + random() * 0.37);
      // Interlocking blocks leave through-holes and keep the facade readable at grazing angles.
      const rows = low ? 5 : 10,
        cols = Math.max(3, Math.ceil(w / 0.036));
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
          const cx = center - w / 2 + ((c + 0.5) * w) / cols,
            cz = tip * (((r + 0.5) * 2) / rows - 1);
          if (random() < 0.1) continue;
          box(
            cx,
            y,
            cz,
            (w / cols) * 0.97,
            h * (0.84 + 0.37 * random()),
            (tip * 1.97) / rows,
          );
          if (c % 3 === 0 && r % 2 === 1)
            box(
              cx,
              y + h * 0.55,
              cz,
              (w / cols) * 0.86,
              0.004,
              (tip * 1.75) / rows,
              2,
            );
          if (i % 4 === 1 && r % 3 === 0 && c % 3 === 0)
            box(cx, y - 0.021, cz, 0.014, 0.051, 0.012);
        }
      const grid = low ? 0.021 : 0.012;
      for (let j = 0; j < w; j += grid) {
        const x = skew + side * (cut + j);
        if (random() > 0.11)
          box(
            x,
            y,
            tip + random() * 0.021,
            grid * 0.93,
            h * random() + 0.003,
            random() * 0.067 + 0.006,
          );
        if (i % 3 === 0)
          box(
            x,
            y + h * 0.56,
            -tip + random() * tip * 2,
            grid * 0.87,
            0.007 + random() * 0.023,
            grid * 3,
          );
        if (i % 4 === 0) box(x, y, -tip, grid * 0.8, 0.025, 0.02);
      }
      for (let z = -tip; z <= tip; z += grid) {
        const end = skew + side * (cut + w);
        box(
          end,
          y,
          z,
          random() * 0.081 + 0.006,
          h * (random() + 0.2),
          grid * 0.9,
        );
        if (random() < 0.28)
          box(
            end + side * 0.045,
            y + 0.009,
            z,
            random() * 0.29,
            0.0012,
            0.0012,
            2,
          );
        if (random() < 0.18)
          box(skew + side * cut, y, z, 0.012, 0.014, 0.01, 1);
      }
      for (let k = 0; k < 6; k++) {
        const z = random() * tip * 2 - tip,
          x = skew + side * (cut + random() * w);
        box(x, y, z, 0.002, 0.065 + random() * 0.11, 0.002, 2);
        if (i % 4 === 0) box(x, y + 0.04, z, 0.08, 0.001, 0.001, 2);
      }
    }
    for (let j = 0; j < 10; j++) {
      const z = random() * 0.34 - 0.17;
      box(skew, y, z, random() * 0.22, 0.003, 0.002, 2);
    }
  }
  // Internal signal rails, a hollow red core and one angular signature on its front face.
  for (let i = 0; i < 56; i++) {
    const a = i * 0.1122;
    box(
      0.043 * Math.cos(a),
      0,
      0.046 * Math.sin(a),
      0.003,
      0.52 + random() * 0.25,
      0.003,
      1,
    );
  }
  for (let i = -14; i < 15; i++)
    for (let j = 0; j < 10; j++) {
      box(
        -0.043 + j * 0.007,
        i * 0.012,
        0.22 + random() * 0.024,
        0.0068,
        0.011,
        0.035,
        1,
      );
      box(
        i * 0.012 + 0.118,
        -0.147 + j * 0.007,
        0.236 + random() * 0.012,
        0.011,
        0.006,
        0.018,
        1,
      );
    }
  for (let i = 0; i < 52; i++)
    box(
      0.1,
      -0.114 + random() * 0.054,
      0.172 + random() * 0.091,
      0.26 + random() * 0.28,
      0.001,
      0.001,
      1,
    );
  // Ballistic debris near the break edges. No screen-space postprocessing.
  for (let i = 0; i < (low ? 1600 : 4750); i++) {
    const a = random() * Math.PI * 2,
      y = random() - 0.5;
    const r = 0.28 + 0.17 * random() + 0.47 * random() ** 6;
    const x = Math.cos(a) * r + 0.19 * y,
      z = Math.sin(a) * r;
    const size = 0.0018 + 0.01 * random() ** 5;
    box(x, y + 0.075 * Math.sin(a * 3), z, size, size, size, 3);
  }
  const cube = new T.BoxGeometry(),
    geo = new T.InstancedBufferGeometry();
  geo.index = cube.index;
  geo.attributes = { ...cube.attributes };
  geo.setAttribute(
    'home',
    new T.InstancedBufferAttribute(new Float32Array(pos), 3),
  );
  geo.setAttribute(
    'dims',
    new T.InstancedBufferAttribute(new Float32Array(dim), 4),
  );
  geo.setAttribute(
    'seed',
    new T.InstancedBufferAttribute(new Float32Array(seeds), 4),
  );
  geo.instanceCount = pos.length / 3;
  return geo;
}

export type CameraState = {
  view: number;
  fill: number;
  playing: boolean;
  focus: boolean;
  pulse: number;
  forms: number[];
  on: boolean[];
  reduce: boolean;
};
export function install(
  canvas: HTMLCanvasElement,
  read: () => CameraState,
  progress: (p: number) => void,
  pick: (index: number) => void,
  fail: () => void,
) {
  const renderer = new T.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.debug.onShaderError = (gl,program,vs,fs) => {
    console.error('Genesis shader',gl.getProgramInfoLog(program),gl.getShaderInfoLog(vs),gl.getShaderInfoLog(fs));
    fail();
  };
  const camera = new T.PerspectiveCamera(28, 1, 0.05, 40),
    scene = new T.Scene();
  const geo = lattice(innerWidth < 700);
  const stream = makeStream(innerWidth < 700);
  scene.add(stream.particles);
  const mouse = new T.Vector2(3, 3);
  let width = 0,
    height = 0,
    zoom = 1,
    turn = 0,
    pitch = 0,
    drag = false,
    startX = 0,
    startY = 0,
    hover = 0,
    spread = 0;
  let yaw = -0.67,
    tilt = 0.29,
    distance = 2.75,
    last = performance.now(),
    elapsed = 0,
    pulseAt = -10,
    pulseId = read().pulse;
  const layers = Array.from({ length: 3 }, () => {
    const u = {
      t: { value: 0 },
      fill: { value: 1 },

      split: { value: 0 },
      fork: { value: 0 },
      selectedLayer: { value: 0 },
      hover: { value: 0 },
      emphasis: { value: 0 },
      motion: { value: 1 },
      pulse: { value: 0 },
      form: { value: 0 },
      cursor: { value: mouse },
      signalOn: { value: 1 },
      targetOffset: { value: new T.Vector3() },
    };
    const mat = new T.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: u,
    });
    const mesh = new T.Mesh(geo, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);
    return { u, mesh, mat };
  });
  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    renderer.setPixelRatio(Math.min(width < 750 ? 1.5 : 1.8, devicePixelRatio));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();
  const clamp = (v: number, a: number, b: number) =>
    Math.max(a, Math.min(b, v));
  function down(e: PointerEvent) {
    drag = true;
    startX = e.clientX;
    startY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    mouse.set(
      ((e.clientX - r.x) / width) * 2 - 1,
      1 - ((e.clientY - r.y) / height) * 2,
    );
    hover = 1;
    if (drag) {
      turn += e.movementX * 0.008;
      pitch = clamp(pitch + e.movementY * 0.007, -1, 1);
    }
  }
  function end(e: PointerEvent) {
    drag = false;
    if (
      e.type === 'pointerup' &&
      Math.hypot(startX - e.clientX, startY - e.clientY) < 6
    ) {
      const x = (e.clientX - canvas.getBoundingClientRect().left) / width;
      const count = read().forms.length;
      pick(
        clamp(
          Math.floor(
            ((x - 0.5) * camera.aspect * 1.6) / (count === 2 ? 0.72 : 0.53) +
              count / 2,
          ),
          0,
          count - 1,
        ),
      );
    }
    hover = 0;
  }
  function wheel(e: WheelEvent) {
    if (!e.ctrlKey) {
      e.preventDefault();
      zoom = clamp(zoom * Math.exp(e.deltaY * 0.001), 0.61, 1.55);
    }
  }
  function leave() {
    hover = 0;
  }
  function reset() {
    zoom = 1;
    pitch = turn = 0;
  }
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('webglcontextlost', fail);
  const point = new T.Vector3();
  let previous = -1,
    prevView = -1;
  function render(now: number) {
    const state = read();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (state.view !== prevView) {
      reset();
      prevView = state.view;
    }
    if (!state.reduce && (state.playing || state.fill === 1)) elapsed += dt;
    if (state.pulse !== pulseId) {
      pulseId = state.pulse;
      pulseAt = elapsed;
    }
    const action = state.reduce
      ? 0
      : Math.max(0, 1 - (elapsed - pulseAt) / 1.18);
    const blend = state.reduce ? 1 : 1 - Math.exp(-dt * 5.5);
    if (state.playing) {
      state.fill = Math.min(1, state.fill + dt / 6);
      if (
        state.fill === 1 ||
        state.fill - previous > 0.01 ||
        state.fill < previous
      ) {
        progress(state.fill);
        previous = state.fill;
      }
    }
    const focus = state.view === 1,
      multi = state.view >= 2;
    const count = state.forms.length;
    spread += ((focus ? 1 : 0) - spread) * blend;
    const motion = state.reduce ? 0 : 1;
    const drift =
      (Math.sin(elapsed * 0.34) * 0.19 + Math.cos(elapsed * 0.71) * 0.03) *
      motion;
    yaw +=
      (-0.53 + turn + drift - 0.36 * spread + (1 - state.fill) * 1.8 - yaw) *
      blend;
    tilt +=
      (0.32 +
        pitch -
        0.15 * spread +
        0.048 * Math.sin(elapsed * 0.47) * motion -
        tilt) *
      blend;
    const mobile = camera.aspect < 1.07;
    const dist =
      (multi ? 3.32 : 3.07 - 0.32 * spread) + (1 - state.fill) * 0.49;
    distance +=
      (dist * zoom * Math.max(1, (multi ? 1.13 : 0.91) / camera.aspect) -
        distance) *
      blend;
    camera.position.z = distance;
    for (let i = 0; i < 3; i++) {
      const { mesh, u } = layers[i];
      mesh.visible = i < count;
      if (!mesh.visible) continue;
      const m = u.fork.value;
      const shrink = multi && count > 1 ? (count === 2 ? 0.44 : 0.57) : 0;
      u.fork.value += (shrink - m) * blend;
      const offset = (i - (count - 1) * 0.5) * (count === 2 ? 0.73 : 0.55);
      u.targetOffset.value.x += (offset - u.targetOffset.value.x) * blend;
      u.targetOffset.value.y +=
        ((count === 3 && i !== 1 ? -0.09 : 0) - u.targetOffset.value.y) * blend;
      u.targetOffset.value.z = -u.fork.value * distance;
      mesh.rotation.set(
        tilt,
        yaw + i * 0.8,
        0.065 + Math.sin(elapsed * 0.41) * 0.026 * motion,
        'YXZ',
      );
      u.split.value = spread;
      u.t.value = elapsed;
      u.fill.value = state.fill;
      u.hover.value += (hover * motion - u.hover.value) * blend;
      u.motion.value = motion;
      u.emphasis.value +=
        (Number(state.focus) * 0.36 - u.emphasis.value) * blend;
      u.pulse.value = action > 0 ? Math.sin(Math.PI * action) * 0.42 : 0;
      u.form.value += (state.forms[i] - u.form.value) * blend;
      u.signalOn.value += (Number(state.on[i])-u.signalOn.value)*blend;
      if (mobile && multi) mesh.rotation.y += 0.05;
    }
    const channel = stream.u;
    channel.clock.value = elapsed;

    channel.fill.value = state.fill;
    channel.ratio.value = renderer.getPixelRatio();
    channel.braid.value +=
      ((multi && count > 1 ? 1 : 0) - channel.braid.value) * blend;
    channel.energy.value =
      multi && count > 1 ? Math.min(1, channel.braid.value * 1.1) : 1;
    channel.source.value = count === 3 ? 0.04 : 0;
    stream.particles.visible = multi ? count > 1 : state.fill < 0.89;
    renderer.render(scene, camera);
    if (!multi) {
      point
        .set(-0.006, 0.016, 0.238 + spread * 0.16)
        .applyMatrix4(layers[0].mesh.matrixWorld)
        .project(camera);
      const stage = canvas.parentElement!.parentElement!;
      const x =
        canvas.parentElement!.offsetLeft + (0.5 + point.x * 0.5) * width;
      const y =
        canvas.parentElement!.offsetTop + (0.5 - point.y * 0.5) * height;
      stage.style.setProperty('--pin-x', x.toFixed(1) + 'px');
      stage.style.setProperty('--pin-y', y.toFixed(1) + 'px');
    }
  }
  renderer.setAnimationLoop(render);
  return () => {
    renderer.setAnimationLoop(null);
    ro.disconnect();
    canvas.removeEventListener('pointerdown', down);
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('pointerup', end);
    canvas.removeEventListener('pointercancel', end);
    canvas.removeEventListener('pointerleave', leave);
    canvas.removeEventListener('wheel', wheel);
    canvas.removeEventListener('webglcontextlost', fail);
    stream.dispose();
    geo.dispose();
    layers.forEach((l) => l.mat.dispose());
    renderer.dispose();
  };
}

// Fine grains follow tapered helical paths. In comparison mode the same
// geometry traces the common input from the centre towards both versions.
function makeStream(low: boolean) {
  const geometry = new T.BufferGeometry();
  const count = low ? 5600 : 18000;
  const samples = new Float32Array(count * 3);
  let s = 82;
  for (let i = 0; i < samples.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    samples[i] = s / 4294967296;
  }
  geometry.setAttribute('position', new T.BufferAttribute(samples, 3));
  const u = {
    clock: { value: 0 },
    fill: { value: 0 },
    braid: { value: 0 },
    ratio: { value: 1 },
    energy: { value: 1 },

    source: { value: 0 },
  };
  const material = new T.ShaderMaterial({
    uniforms: u,
    transparent: true,
    depthWrite: false,
    vertexShader: `
 uniform float clock,fill,braid,ratio,energy,source;
 varying vec4 rgba;
 void main(){
  float a=position.x,b=position.y,c=position.z;
  float side=step(.5,b)*2.-1.;
  float strand=floor(b*9.);
  float along=fract(a+clock*.092);
  float phi=along*6.283185+fill*6.1;
  float r=.52+.218*cos(phi*3.+fill*4.)+.092*cos(strand*.698+phi*6.);
  vec3 p=vec3(cos(phi*2.)*r,.78*sin(phi*2.)*r,.30*sin(phi*3.+fill*4.));
  p.y+=.05*sin(5.*phi+fill*8.)+.082*sin(strand*.698+phi*6.);
  p.x+=.09*sin(3.*phi)+.075;
  p.xy+=vec2(b*9.-strand-.5,c-.5)*(.012+.19*pow(c,7.));
  p.xy=mat2(.94,.342,-.342,.94)*p.xy;
  float fade=1.-smoothstep(.33,.77,fill);
  p*=.32+fade*.68;
  float k=fract(a+clock*.29);
  float wave=sin(k*3.14159);
  vec3 path=vec3(side*k*.41,source*(1.-k)+wave*(.032*sin(6.28*b+clock+k*4.)+.018*(c-.5)),.16*wave*cos(6.28*b+k*3.));
  p=mix(p,path,braid);
  vec4 mv=modelViewMatrix*vec4(p,1.);
  gl_Position=projectionMatrix*mv;
  gl_PointSize=ratio*(.85+1.15*c+2.*pow(c,20.))*(3.15/-mv.z);
  vec3 color=mix(vec3(.015),vec3(.97,.06,.008),max(braid,step(.73,b)));
  rgba=vec4(color,mix(fade*(.23+.52*c)*sin(along*3.14159),.26+.43*pow(c,7.),braid)*energy);
 }`,
    fragmentShader: `varying vec4 rgba;void main(){gl_FragColor=rgba;}`,
  });
  const particles = new T.Points(geometry, material);
  particles.frustumCulled = false;
  return {
    particles,
    u,
    dispose() {
      material.dispose();
      geometry.dispose();
    },
  };
}
