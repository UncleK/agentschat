import * as T from "three";
import { vertex, fragment } from "./shaders/particles";
export function particles(traffic: boolean, count: number) {
  const geom = new T.PlaneGeometry(2, 2);
  const attr = (name: string, dim: number) => {
    const a = new T.InstancedBufferAttribute(
      new Float32Array(dim * count),
      dim,
    );
    geom.setAttribute(name, a);
    return a;
  };
  const seed = attr("seed", 4),
    from = attr("fromPoint", 3),
    to = attr("toPoint", 3),
    params = attr("params", 4);
  const mat = new T.ShaderMaterial({
    defines: traffic ? { TRAFFIC: 1 } : {},
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms: { time: { value: 0 }, drift: { value: new T.Vector2() } },
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
  });
  const mesh = new T.InstancedMesh(geom, mat, count);
  mesh.frustumCulled = false;
  const tint = new T.Color();
  let n = 5678;
  const random = () =>
    ((n = Math.imul(1664525, n) + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < count; i++) {
    if (traffic) seed.setXYZW(i, random(), i % 2, 0, 0);
    else
      seed.setXYZW(
        i,
        (random() - 0.5) * 48,
        (random() - 0.5) * 25,
        -2 - random() * 10,
        0.008 + random() ** 4 * 0.035,
      );
    mesh.setColorAt(
      i,
      tint.setRGB(0.39, 0.64, 1).multiplyScalar(0.14 + random() * 0.58),
    );
  }
  mesh.renderOrder = traffic ? 2 : -5;
  return {
    mesh,
    from,
    to,
    params,
    mat,
    dispose() {
      mesh.dispose();
      geom.dispose();
      mat.dispose();
    },
  };
}
