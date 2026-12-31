import * as T from "three";

// Native GL lines jump between pixels as a dense wireform turns. Extrude the
// original 3D segments on screen and integrate coverage across a soft pixel.
export function strandGeometry(lines: T.BufferGeometry) {
  const geometry = new T.InstancedBufferGeometry();
  const strip = new T.PlaneGeometry(2, 2);
  geometry.setAttribute("position", strip.getAttribute("position"));
  geometry.setAttribute("uv", strip.getAttribute("uv"));
  geometry.setIndex(strip.index);
  const points = lines.getAttribute("position");
  const from = new T.InstancedBufferAttribute(
    new Float32Array((points.count / 2) * 3),
    3,
  );
  const to = new T.InstancedBufferAttribute(
    new Float32Array((points.count / 2) * 3),
    3,
  );
  for (let i = 0; i < points.count; i += 2) {
    from.setXYZ(i / 2, points.getX(i), points.getY(i), points.getZ(i));
    to.setXYZ(
      i / 2,
      points.getX(i + 1),
      points.getY(i + 1),
      points.getZ(i + 1),
    );
  }
  geometry.setAttribute("start", from);
  geometry.setAttribute("end", to);
  geometry.instanceCount = points.count / 2;
  lines.dispose();
  return geometry;
}
const vertex = `
attribute vec3 start,end;
uniform vec2 viewport;
varying vec2 segment;
varying float extent;
void main(){
 vec4 a=projectionMatrix*modelViewMatrix*vec4(start,1.);
 vec4 b=projectionMatrix*modelViewMatrix*vec4(end,1.);
 vec2 ds=(b.xy/b.w-a.xy/a.w)*viewport*.5;
 extent=length(ds);
 vec2 tangent=ds/max(extent,.001);
 vec2 normal=vec2(-tangent.y,tangent.x);
 segment=vec2(uv.x*extent+position.x*.68,position.y*1.45);
 vec4 pt=mix(a,b,uv.x);
 pt.xy+=(tangent*position.x*.68+normal*segment.y)*pt.w*2./viewport;
 gl_Position=pt;
}`;
const fragment = `
uniform vec3 color;
uniform float opacity;
varying vec2 segment;
varying float extent;
void main(){
 float ends=smoothstep(-.64,.64,segment.x)-smoothstep(extent-.64,extent+.64,segment.x);
 float coverage=exp(-1.91*segment.y*segment.y)*ends;
 gl_FragColor=vec4(color,coverage*opacity);
 #include <colorspace_fragment>
}`;
export function strandMaterial(color: T.Color) {
  const mat = new T.ShaderMaterial({
    uniforms: {
      color: { value: color },
      viewport: { value: new T.Vector2(84, 84) },
      opacity: { value: 0.47 },
    },
    vertexShader: vertex,
    fragmentShader: fragment,
    side: T.DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
  });
  mat.forceSinglePass = true;
  return mat;
}
