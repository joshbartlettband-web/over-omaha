// The Over Omaha city model, prepared ahead of time by city/build.py from public data:
// USDA aerial photos, USGS lidar and OpenStreetMap. Nothing in it comes from Google.
import * as THREE from 'three';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';

export const CITY_CREDIT = 'USDA NAIP aerial photos; USGS 3DEP; © OpenStreetMap contributors';
// In the blended view the model fills in beyond a ring around you, and Google's live map fills the inside.
export const RING = `uniform vec3 uEye;uniform float uRing;
float grain(){return fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));}
float past(vec3 air){return (length(air.xz+cameraPosition.xz-uEye.xz)-uRing)/1000.+.5;}`;

export function createCity({ scene, renderer, G, AIR }) {
  const group = new THREE.Group(); group.visible = false; scene.add(group);
  const ktx = new KTX2Loader().setTranscoderPath('./basis/').setWorkerLimit(2);
  const U = { ...G, uNight: { value: 0 }, t: { value: 0 } };
  const city = { group, ready: false, index: null, chunks: [], offset: 0, U, waiting: 0, blend: { value: 0 } };
  const HEAD = AIR + RING + `uniform float uNight,uCut;varying vec3 vAir;
    vec3 flatN(){return normalize(cross(dFdx(vAir),dFdy(vAir)));}
    void cut(){if(uCut>.5&&past(vAir)<grain())discard;}
    vec3 finish(vec3 c,float glow){c=mix(vec3(dot(c,vec3(.2126,.7152,.0722))),c,uSat)*uTint;return mix(c,horizon(vAir),smoothstep(uNear,uFar,length(vAir))*(1.-glow*.35));}`;
  const VERT = 'varying vec3 vAir;';
  const END = 'gl_Position=projectionMatrix*viewMatrix*w;vAir=w.xyz-cameraPosition;';
  const OUT = '\n#include <colorspace_fragment>\n}';
  const mat = (vertexShader, fragmentShader, more = {}, opt = {}) => new THREE.ShaderMaterial({ vertexShader: VERT + vertexShader, fragmentShader: HEAD + fragmentShader + OUT, uniforms: { ...U, uCut: city.blend, ...more }, fog: false, ...opt });

  // ground and roofs both wear the aerial photo
  const blank = new THREE.DataTexture(new Uint8Array([120, 122, 108, 255]), 1, 1); blank.colorSpace = THREE.SRGBColorSpace; blank.needsUpdate = true;
  const photoMat = map => mat(`attribute float grey;varying vec2 v;varying float g;void main(){v=uv;g=grey;vec4 w=modelMatrix*vec4(position,1.);${END}}`,
    `uniform sampler2D map;varying vec2 v;varying float g;void main(){cut();vec3 c=texture2D(map,v).rgb;float s=max(g*255.-1.,0.)/255.;if(g>.002)c=vec3(s*s*1.05);
      c*=1.+uLit*(dot(flatN(),uSun)*.8-.1);gl_FragColor=vec4(finish(c,0.),1.);`, { map: { value: map } }, { side: THREE.DoubleSide });

  // walls: windows are worked out per pixel, so they stay crisp near and far and need no image files
  const wallMat = mat(`attribute vec4 a;attribute vec4 c;varying vec4 q;varying vec4 k;void main(){q=a*.05;k=c;vec4 w=modelMatrix*vec4(position,1.);${END}}`,
    `varying vec4 q;varying vec4 k;
    float hash(vec2 p){return fract(sin(dot(p,vec2(41.3,289.1)))*43758.5);}
    float span(float x,float h,float w){return mix(clamp((h-abs(fract(x)-.5))/w+.5,0.,1.),2.*h,smoothstep(.45,1.1,w));}
    void main(){cut();vec3 base=k.rgb*k.rgb;float id=floor(k.a*255.+.5),kind=floor(id/32.),seed=id-kind*32.;vec3 n=flatN(),view=normalize(vAir);
      float bay=kind<.5?3.6:kind<1.5?2.7:kind<2.5?3.1:1.7,floorH=kind<.5?2.9:kind<2.5?3.7:3.9;
      float nb=max(1.,floor(q.z/bay)),x=q.x/max(q.z,.1)*nb,y=(q.y-.5)/floorH;
      vec2 sz=kind<.5?vec2(.16,.22):kind<1.5?vec2(.27,.31):kind<2.5?vec2(.33,.27):vec2(.46,.4);
      float fx=max(fwidth(x),1e-4),fy=max(fwidth(y),1e-4),win=span(x,sz.x,fx)*span(y,sz.y,fy);
      win*=step(0.,q.y)*smoothstep(0.,.25,q.w-q.y-.7);if(kind>3.5)win*=kind<4.5&&q.y>q.w-3.2?.5:0.;if(q.z<bay*.6)win=0.;
      float deck=step(5.5,kind)*step(kind,6.5),metal=step(6.5,kind),yd=(q.y-.3)/3.2,fd=max(fwidth(yd),1e-4);
      if(deck>.5)win=span(yd,.24,fd)*step(.3,q.y)*smoothstep(0.,.2,q.w-q.y-1.)*(1.-.8*span(q.x/9.,.03,max(fwidth(q.x/9.),1e-4)));
      float sun=max(dot(n,uSun),0.),sky=.5+.5*n.y;vec2 cell=floor(vec2(x,y));float near=1.-smoothstep(.4,1.2,max(fx,fy)),h=mix(.5,hash(cell+seed*7.),near);
      base*=1.+.05*(hash(floor(q.xy*vec2(1.6,4.)))-.5)*near;base*=1.-.12*smoothstep(3.,0.,q.y)*step(.5,kind);
      base*=1.-metal*.13*span(q.x/1.2,.12,max(fwidth(q.x/1.2),1e-4));
      vec3 c=base*(.56+.16*sky+(.42+uLit)*sun);
      vec3 r=reflect(view,n);float f=.18+.6*pow(1.-abs(dot(view,n)),3.);vec3 glass=vec3(.03,.045,.06)+base*(kind>2.5?.35:.05);
      glass=mix(glass,mix(horizon(r),uZen,clamp(r.y*1.6,0.,1.)),f);glass+=uGlow*.8*pow(max(dot(r,uSun),0.),24.)*near;
      float on=smoothstep(.62-.12*step(2.5,kind),.7,h)*uNight;if(near<.99)on=mix(.45*uNight,on,near);
      if(deck>.5){glass=vec3(.035,.032,.03);on=.4*uNight;h=.2;}
      c=mix(c,glass+vec3(1.,.66,.3)*on*(.7+h),win);gl_FragColor=vec4(finish(c,on*win),1.);`);

  const blob = new THREE.IcosahedronGeometry(1, 0);
  const treeMat = mat(`attribute vec3 at;attribute float tall;attribute vec3 tint;varying vec3 c;varying vec3 n;void main(){float h=tall*31.875,a=dot(at.xz,vec2(.7,1.3));mat2 m=mat2(cos(a),-sin(a),sin(a),cos(a));vec3 p=position;p.xz=m*p.xz;
      n=p;c=tint*tint*(.75+.45*(p.y*.5+.5));vec4 w=modelMatrix*vec4(at,1.);w.xyz+=p*vec3(.34,.42,.34)*h+vec3(0.,h*.58,0.);${END}}`,
    `varying vec3 c;varying vec3 n;void main(){cut();gl_FragColor=vec4(finish(c*(.8+(.4+uLit)*max(dot(normalize(n),uSun),0.)),0.),1.);`);
  const waterMat = mat(`varying vec2 p;void main(){vec4 w=modelMatrix*vec4(position,1.);p=w.xz;${END}}`,
    `uniform float t;varying vec2 p;void main(){cut();vec3 v=normalize(vAir);float d=length(vAir),fade=1./(1.+d*.004);
      vec2 b=p+vec2(sin(p.y*.017+t*.21),sin(p.x*.013-t*.17))*23.;
      vec2 s=vec2(sin(dot(b,vec2(.31,.12))+t*1.3)+.8*sin(dot(b,vec2(-.17,.53))+t*1.9)+.6*sin(dot(b,vec2(.93,-.41))-t*2.7),sin(dot(b,vec2(.09,.37))+t*1.1)+.8*sin(dot(b,vec2(.61,.23))-t*1.6)+.6*sin(dot(b,vec2(-.52,.87))+t*2.4));
      vec3 n=normalize(vec3(s.x*.022*fade,1.,s.y*.022*fade)),r=reflect(v,n);r.y=abs(r.y);float f=.06+.94*pow(1.-max(dot(-v,n),0.),4.);
      vec3 c=mix(vec3(.13,.12,.075)*uTint,mix(horizon(r),uZen,clamp(r.y*1.8,0.,1.)),f)+uGlow*(1.4*pow(max(dot(r,uSun),0.),90.)+.25*pow(max(dot(r,uSun),0.),10.))*f;
      gl_FragColor=vec4(mix(c,horizon(vAir),smoothstep(uNear,uFar,d)),1.);`, {}, { side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
  const cableMat = mat(`void main(){vec4 w=modelMatrix*vec4(position,1.);${END}}`, `void main(){cut();float d=length(vAir);gl_FragColor=vec4(finish(vec3(.75),0.),.8*(1.-smoothstep(400.,2200.,d)));`, {}, { transparent: true, depthWrite: false });

  async function unpack(name) {
    const r = await fetch(`./city/${name}.bin.gz`); if (!r.ok) throw new Error('city ' + r.status);
    const buf = await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const n = new DataView(buf).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), T = { int16: Int16Array, uint16: Uint16Array, uint8: Uint8Array, uint32: Uint32Array, float32: Float32Array };
    const out = { head }; for (const [k, [type, at, len]] of Object.entries(head.arrays)) out[k] = new T[type](buf, 4 + n + at, len);
    return out;
  }
  const geo = (o, ix) => { const g = new THREE.BufferGeometry(); for (const [k, [arr, size, norm]] of Object.entries(o)) g.setAttribute(k, new THREE.BufferAttribute(arr, size, !!norm)); if (ix) g.setIndex(new THREE.BufferAttribute(ix, 1)); return g; };
  const uploads = [];
  function texture(name) { return new Promise((ok, no) => ktx.load(`./city/${name}.ktx2`, t => { t.anisotropy = city.aniso ?? 2; uploads.push(() => { renderer.initTexture(t); ok(t); }); }, undefined, no)); }

  async function loadChunk(c) {
    c.state = 1; city.waiting++;
    try {
      const d = await unpack(c.n), q = city.index.q, g = new THREE.Group(); g.position.fromArray(d.head.o); g.scale.setScalar(q);
      c.photo = photoMat(blank); const add = (ge, m, set) => { const me = new THREE.Mesh(ge, m); g.add(me); if (set) c[set].push(me); return me; };
      add(geo({ position: [d.gp, 3], uv: [d.gu, 2, 1], grey: [new Uint8Array(d.gp.length / 3), 1, 1] }, d.gi), c.photo);
      for (const [p, set] of [['w', null], ['hw', 'small']]) if (d[p + 'p']) add(geo({ position: [d[p + 'p'], 3], a: [d[p + 'a'], 4], c: [d[p + 'c'], 4, 1] }, d[p + 'i']), wallMat, set);
      for (const [p, set] of [['r', null], ['hr', 'small']]) if (d[p + 'p']) add(geo({ position: [d[p + 'p'], 3], uv: [d[p + 'u'], 2, 1], grey: [d[p + 'g'], 1, 1] }, d[p + 'i']), c.photo, set);
      if (d.tp) { const ge = new THREE.InstancedBufferGeometry(); ge.index = blob.index; ge.setAttribute('position', blob.attributes.position); ge.setAttribute('at', new THREE.InstancedBufferAttribute(d.tp, 3)); ge.setAttribute('tall', new THREE.InstancedBufferAttribute(d.th, 1, true)); ge.setAttribute('tint', new THREE.InstancedBufferAttribute(d.tc, 3, true)); ge.instanceCount = d.th.length;
        ge.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 480 / q); add(ge, treeMat, 'trees'); }
      group.add(g); c.group = g; c.state = 2;
      const t = await texture(c.n + '_1'); c.low = t; if (!c.high) c.photo.uniforms.map.value = t;
    } catch (e) { console.warn(e); if (!c.group) c.state = 0; c.tries = (c.tries ?? 0) + 1; }
    city.waiting--;
  }
  async function sharpen(c) {
    c.sharp = 1; try { const t = await texture(c.n + '_2'); if (c.sharp !== 1) { t.dispose(); return; } c.high = t; c.sharp = 2; c.photo.uniforms.map.value = t; } catch (e) { console.warn(e); c.sharp = 3; }
  }
  function soften(c) { c.sharp = 0; if (c.high) { c.photo.uniforms.map.value = c.low ?? blank; c.high.dispose(); c.high = null; } }

  city.load = () => city.loading ??= (async () => {
    ktx.detectSupport(renderer);
    const r = await fetch('./city/index.json'); if (!r.ok) throw new Error('city ' + r.status);
    const ix = city.index = await r.json(); city.chunks = ix.chunks.map(c => ({ ...c, state: 0, sharp: 0, small: [], trees: [] }));
    const [nw, ne, , sw] = ix.corners, W = Math.hypot(ne[0] - nw[0], ne[1] - nw[1]), H = Math.hypot(sw[0] - nw[0], sw[1] - nw[1]);
    city.frame = { nw, W, H, e: [(ne[0] - nw[0]) / W, (ne[1] - nw[1]) / W], s: [(sw[0] - nw[0]) / H, (sw[1] - nw[1]) / H] };
    const x = await unpack('extra'); city.hm = x.hm; city.hw = ix.hm[0]; city.hh = ix.hm[1];
    if (x.wp) { const m = new THREE.Mesh(geo({ position: [x.wp, 3] }, x.wi), waterMat); m.renderOrder = 1; group.add(m); }
    if (x.cp?.length) group.add(new THREE.LineSegments(geo({ position: [x.cp, 3] }), cableMat));
    const N = 33, uv = [], id = []; for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { uv.push(i / (N - 1), j / (N - 1)); if (i < N - 1 && j < N - 1) { const k = j * N + i; id.push(k, k + N, k + 1, k + 1, k + N, k + N + 1); } }
    for (let k = 0; k < ix.far * ix.far; k++) { const m = photoMat(blank), me = new THREE.Mesh(geo({ position: [x.fp.subarray(k * N * N * 3, (k + 1) * N * N * 3), 3], uv: [new Float32Array(uv), 2], grey: [new Uint8Array(N * N), 1, 1] }, new Uint16Array(id)), m); group.add(me);
      texture(`far_${k % ix.far}_${Math.floor(k / ix.far)}`).then(t => { m.uniforms.map.value = t; }, console.warn); }
    city.ready = true;
  })().catch(e => { city.loading = null; throw e; });

  // metres in from the nearest edge of the modelled area; negative outside it
  const place = (x, z) => { const f = city.frame, dx = x - f.nw[0], dz = z - f.nw[1]; return [dx * f.e[0] + dz * f.e[1], dx * f.s[0] + dz * f.s[1]]; };
  city.edge = (x, z) => { if (!city.frame) return -1e9; const [u, v] = place(x, z), f = city.frame; return Math.min(u, v, f.W - u, f.H - v); };
  // height of the ground or roof below, from a lookup table
  city.height = (x, z) => { const [u, v] = place(x, z), c = Math.floor(u / 4), r = Math.floor(v / 4); if (c < 0 || r < 0 || c >= city.hw || r >= city.hh) return null; return city.hm[r * city.hw + c] * .1 - 100 + city.offset; };
  // how far you can go before meeting something
  city.probe = (p, d, far) => { for (let s = 6; s < far; s += 4) { const h = city.height(p.x + d.x * s, p.z + d.z * s); if (h !== null && h > p.y + d.y * s - 3) return s; } return null; };
  // true while the pieces around you are still arriving
  city.busy = p => !city.ready || uploads.length > 0 || city.chunks.some(c => c.state !== 2 && (c.tries ?? 0) < 3 && Math.hypot(c.o[0] - p.x, c.o[2] - p.z) < 2200) || city.chunks.some(c => c.sharp === 1);
  city.update = (p, dt, now, sharp, from = 0) => {
    if (!city.ready || !group.visible) return;
    U.t.value = now / 1000 % 1000; group.position.y += (city.offset - group.position.y) * Math.min(1, dt * 2);
    for (const c of city.chunks) c.d = Math.hypot(Math.max(0, Math.abs(c.o[0] - p.x) - 320), Math.max(0, Math.abs(c.o[2] - p.z) - 320));
    const order = city.order ??= [...city.chunks]; order.sort((a, b) => a.d - b.d);
    const far = G.uFar.value, near = sharp ? 850 : 600; let hot = 0;
    for (const c of order) {
      if (from && c.d + 950 < from) { if (c.group) c.group.visible = false; if (c.sharp === 2) soften(c); continue; }     // Google covers this part
      if (c.state === 0 && city.waiting < 4 && c.d < far && (c.tries ?? 0) < 3) loadChunk(c);
      if (c.state !== 2) continue;
      c.group.visible = c.d < far;
      for (const m of c.small) m.visible = c.d < (from ? 0 : sharp ? 3200 : 2300); for (const m of c.trees) m.visible = c.d < (sharp ? 1300 : 800);
      if (!from && c.d < near && hot < 12) { hot++; if (c.sharp === 0 && c.low && uploads.length < 2) sharpen(c); } else if (c.sharp === 2 && c.d > near + 350) soften(c);
    }
  };
  city.upload = () => { uploads.shift()?.(); };
  return city;
}
