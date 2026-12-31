export const vertex = `
attribute vec4 seed;
varying vec2 vUv;
varying vec3 vColor;
uniform float time;
uniform vec2 drift;
#ifdef TRAFFIC
 attribute vec3 fromPoint;
 attribute vec3 toPoint;
 attribute vec4 params;
#endif
void main(){
 vUv=uv;
 #ifdef TRAFFIC
 vec3 d=toPoint-fromPoint;
 vec3 offset=vec3(-d.y,d.x,1.)*.19;
 float t=fract(seed.x+params.x);
 if(seed.y>.5)t=1.-t;
 float u=1.-t;
 vec3 p=fromPoint+d*(3.*u*u*t*.39+3.*u*t*t*.61+t*t*t)+offset*3.*u*t*(u-t);
 vec4 eye=modelViewMatrix*vec4(p,1.);
 vec2 along=normalize((mat3(modelViewMatrix)*d).xy+vec2(.0001));
 vec2 norm=vec2(-along.y,along.x);
 eye.xy+=(along*position.x*2.65+norm*position.y)*params.z;
 vColor=instanceColor*params.y*params.w;
 #else
 vec3 p=seed.xyz;
 p.xy+=drift*(p.z+8.)*.04+vec2(sin(time*.07+seed.y),cos(time*.05+seed.x))*.35;
 vec4 eye=modelViewMatrix*vec4(p,1.);
 float size=max(seed.w,abs(eye.z)*.00165);
 eye.xy+=position.xy*size;
 vColor=instanceColor*min(1.,seed.w*seed.w/(size*size))*.76;
 #endif
 gl_Position=projectionMatrix*eye;
}
`;
export const fragment = `
varying vec2 vUv;
varying vec3 vColor;
void main(){
 float d=length(vUv*2.-1.);
 gl_FragColor=vec4(vColor,exp(-d*d*6.)*(1.-smoothstep(.6,1.,d)));
}`;
