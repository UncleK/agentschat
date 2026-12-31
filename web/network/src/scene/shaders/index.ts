export const basic = `
varying vec2 vUv;
varying vec3 vN,vEye;
void main(){
 vUv=uv;vN=normalize(normalMatrix*normal);
 vec4 p=modelViewMatrix*vec4(position,1.);
 vEye=-p.xyz;
 gl_Position=projectionMatrix*p;
}`;
export const shell = `
varying vec3 vN,vEye;uniform vec3 tint;uniform float time,fade,ring,glint;
void main(){
 vec3 n=normalize(vN);
 float f=1.-clamp(dot(n,normalize(vEye)),0.,1.);
 float edge=pow(f,3.2);
 float shine=pow(max(0.,dot(n,normalize(vec3(-.46,.74,.42)))),25.);
 float ripple=exp(-95.*pow(abs(f-ring),2.))*step(0.,ring);
 vec3 col=tint*(.022+edge*1.42+glint*.14+ripple*1.8)+vec3(.55,.76,1.)*shine*.35;
 gl_FragColor=vec4(col,fade*(.16+.83*smoothstep(.22,.98,f)+shine*.37+ripple*.38));
 #include <colorspace_fragment>
}`;
export const orbit = `
varying vec2 vUv;uniform vec3 tint;uniform float arc,fade,glint;
void main(){
 vec2 p=(vUv-.5)*2.44;
 float radius=length(p);
 float pixel=max(fwidth(radius),.0001);
 float angle=atan(p.y,p.x+1e-7)/6.2831853;
 float u=fract(.25-angle);
 float band=1.-smoothstep(max(0.,.020-pixel*.55),.020+pixel*.55,abs(radius-1.076));
 float period=pixel*84./6.76;
 float gap=abs(fract(u*84.)-.5);
 float dash=1.-smoothstep(.38-period*.5,.38+period*.5,gap);
 dash=mix(dash,.76,smoothstep(.21,.72,period));
 float ends=1.-smoothstep(arc-pixel*.08,arc+pixel*.08,u);
 float coverage=band*min(1.,.046/pixel)*dash*ends*step(.001,arc);
 gl_FragColor=vec4(tint*(1.66+glint*1.6),fade*coverage);
 #include <colorspace_fragment>
}`;
export const coreVertex = basic.replace(
  "vec4 p=modelViewMatrix*vec4(position,1.);",
  `
 vec3 pos=position;
 #ifdef RIBBON
 float t=position.x;
 pos.y+=.25*sin(t*4.2+time*1.75+position.z*6.)*cos(t*1.6);
 pos.z+=.12*cos(t*5.+time+position.y*3.);
 #endif
 vec4 p=modelViewMatrix*vec4(pos,1.);`,
);
export const coreFragment = `
varying vec2 vUv;varying vec3 vN,vEye;uniform vec3 tint,alt;uniform float time,fade;
void main(){
 vec3 n=normalize(vN);vec3 eye=normalize(vEye);
 float f=pow(max(0.,1.-abs(dot(n,eye))),2.);
 float alpha=fade;
 float diffuse=.28+.5*abs(dot(n,normalize(vec3(.75,.85,.4))));
 float sheen=pow(abs(dot(reflect(-eye,n),normalize(vec3(.3,.6,.8)))),9.);
 vec3 col=mix(tint,alt,.5+.5*n.x)*diffuse;
 #ifdef KNOT
 float rib=pow(.5+.5*cos(vUv.x*580.-time*3.),6.);
 float thread=pow(.5+.5*sin(vUv.y*125.66),9.);
 rib=mix(rib,.23,smoothstep(1.2,3.8,fwidth(vUv.x)*580.));
 thread=mix(thread,.18,smoothstep(1.2,3.8,fwidth(vUv.y)*125.66));
 col*=.59+rib*.54+thread*.42;
 #endif
 #ifdef CRYSTAL
 vec3 ray=refract(-eye,n,1./1.52);
 vec2 uv=fract(vUv*3.);
 float caustic=pow(abs(sin(ray.x*9.+ray.y*5.+uv.x*3.12+uv.y*1.9)),10.);
 float facets=pow(1.-abs(uv.x+uv.y-1.),32.);
 col=col*.28+mix(alt,tint,ray.y*.5+.5)*(.16+caustic*.7+facets*.46);
 #endif
 #ifdef RIBBON
 float stripe=vUv.y*18.;
 float sw=max(fwidth(stripe),.001);
 float band=1.-smoothstep(.15-sw*.5,.15+sw*.5,abs(fract(stripe+.5)-.5));
 alpha*=mix(.16+.78*band,.39,smoothstep(.5,1.,sw));
 col=tint*(1.33+sin(vUv.x*12.+time)*.35);
 #endif
 gl_FragColor=vec4(col+tint*f*1.7+vec3(.72,.9,1.)*sheen*.65,alpha);
 #include <colorspace_fragment>
}`;
export const linkVertex = `
uniform vec3 a,b;
varying vec2 vUv;
vec3 bezier(float t){
 vec3 d=b-a;vec3 offset=vec3(-d.y,d.x,1.)*.19;
 float u=1.-t;
 return u*u*u*a+3.*u*u*t*(a+d*.39+offset)+3.*u*t*t*(b-d*.39-offset)+t*t*t*b;
}
uniform float width;
void main(){
 vUv=uv;float t=uv.x;
 vec3 p=bezier(t);
 vec3 tangent=mat3(modelViewMatrix)*(bezier(t+.002)-p);
 vec4 eye=modelViewMatrix*vec4(p,1.);
 vec3 side=normalize(cross(tangent,-eye.xyz)+vec3(.0000001));
 gl_Position=projectionMatrix*vec4(eye.xyz+side*(uv.y-.5)*width,1.);
}`;
export const linkFragment = `
uniform vec3 tint,alt;uniform float fade,power,clock,spread;
varying vec2 vUv;
void main(){
 float t=vUv.x;float u=(vUv.y-.5)*2.;
 float d=abs(u);float halo=exp(-d*d*4.5);
 float strand=abs(abs(u)-(.32+.13*sin(t*11.+clock*.35)));
 float w=max(.064,fwidth(u)*.64);
 float fiber=exp(-d/w)*(.064/w)+.42*exp(-strand/(w*.62))*power*(.064/w);
 float on=1.-smoothstep(spread,spread+.08,t);
 gl_FragColor=vec4(mix(tint,alt,smoothstep(.15,.85,t))*(.38+power*1.42),(.11*halo+fiber)*fade*on);
 #include <colorspace_fragment>
}`;
export const skyVertex = `
varying vec2 vUv;
void main(){vUv=uv;gl_Position=vec4(position.xy,.9999,1.);}
`;
export const skyFragment = `
uniform float time;varying vec2 vUv;
float hash(vec3 p){p=fract(p*.1031);p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);}
float noise(vec3 v){
 vec3 q=floor(v);vec3 r=smoothstep(0.,1.,fract(v));
 return mix(mix(mix(hash(q),hash(q+vec3(1,0,0)),r.x),mix(hash(q+vec3(0,1,0)),hash(q+vec3(1,1,0)),r.x),r.y),
 mix(mix(hash(q+vec3(0,0,1)),hash(q+vec3(1,0,1)),r.x),mix(hash(q+vec3(0,1,1)),hash(q+1.),r.x),r.y),r.z);
}
void main(){
 vec2 p=(vUv-.5)*vec2(1.4,1.);
 float fog=0.;
 for(int i=0;i<5;i++){
   vec3 v=vec3(p*(2.8+float(i)*.22),time*.013+float(i)*.4);
   fog+=noise(v+noise(v*3.))*.17;
 }
 float r=clamp(length(p)*1.35,0.,1.);
 vec3 col=mix(vec3(.005,.012,.033),vec3(.002,.004,.012),r);
 float haze=pow(fog,2.7)*(.62+.38*noise(vec3(p*9.,time*.009)));
 col+=mix(vec3(.004,.045,.088),vec3(.049,.016,.125),vUv.x)*haze;
 gl_FragColor=vec4(col,1.);
 #include <colorspace_fragment>
}`;
