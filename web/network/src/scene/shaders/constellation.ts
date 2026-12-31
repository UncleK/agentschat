export const vertex = `
attribute vec4 style;
uniform float viewportHeight, reveal, hoverIndex;
varying vec2 vPoint;
varying vec3 vColor;
varying vec4 vStyle;
void main() {
 vec4 eye=modelViewMatrix*vec4(instanceMatrix[3].xyz,1.);
 float hover=1.-step(.4,abs(style.w-hoverIndex));
 float depth=max(1.,-eye.z);
 float px=2.*depth/(viewportHeight*projectionMatrix[1][1]);
 float size=clamp(style.x/px,3.45,20.)*(1.+hover*.47);
 eye.xy+=position.xy*px*size*1.68;
 vPoint=position.xy*1.68;
 vStyle=vec4(style.y,style.z,hover,clamp((depth-8.)/6.,0.,1.)*reveal);
 vColor=instanceColor;
 gl_Position=projectionMatrix*eye;
}`;
export const fragment = `
varying vec2 vPoint;
varying vec3 vColor;
varying vec4 vStyle;
uniform float dim;
void main(){
 vec2 p=vPoint;
 float r=length(p);
 float aa=max(fwidth(r),.015);
 float opacity=vStyle.w*mix(dim,1.,vStyle.z);
 float disc=1.-smoothstep(.85-aa*.58,.85+aa*.58,r);
 float rim=exp(-pow(abs(r-.79)/max(.091,aa*.67),2.));
 float halo=.32*exp(-r*r*1.45);
 float shape=vStyle.y;
 float angle=atan(p.y,p.x+1e-7);
 float petal=.34+.102*cos(angle*(3.+mod(shape,4.)));
 float glyph=1.-smoothstep(0.,.08+aa,abs(r-petal));
 float star=exp(-r*r*8.);
 float center=mix(.63*glyph+.45*star,.94*star,smoothstep(.105,.26,aa));
 float live=vStyle.x;
 float cap=exp(-27.*dot(p-vec2(-.29,.44),p-vec2(-.29,.44)));
 vec3 rgb=vColor*(.108+.57*rim+center*.95+halo)+vec3(.31,.53,.69)*cap;
 rgb+=live*vec3(.07,.74,.86)*(rim+.42*star);
 rgb+=vColor*vStyle.z*.39;
 gl_FragColor=vec4(rgb,opacity*clamp(disc*.9+halo+rim*.4,0.,1.));
 #include <colorspace_fragment>
}`;
