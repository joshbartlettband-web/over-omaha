import { isPhone } from './pair.js';
import * as THREE from 'three';
import { createCity, CITY_CREDIT, RING } from './city.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer, Scheduler } from '3d-tiles-renderer';
import { CesiumIonAuthPlugin, GoogleCloudAuthPlugin } from '3d-tiles-renderer/core/plugins';
import { SphereRegion, LoadRegionPlugin, GLTFExtensionsPlugin, ReorientationPlugin, TileCompressionPlugin, UnloadTilesPlugin } from '3d-tiles-renderer/plugins';
import dracoJs from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js.txt';
import dracoWasm from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm';

const $ = id => document.getElementById(id), rad = Math.PI / 180;
const { clamp, damp } = THREE.MathUtils;
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

// name, latitude, longitude, height above ground (m), compass heading, distance back from the spot (m)
const PLACES = [
  ['Downtown Omaha', 41.2592, -95.9378, 170, 285, 900],
  ['Gene Leahy Mall', 41.2581, -95.9325, 90, 270, 450],
  ['Bob Kerrey Bridge', 41.2659, -95.9232, 80, 330, 500],
  ['Henry Doorly Zoo', 41.2260, -95.9285, 110, 200, 500],
  ['South Omaha Stockyards', 41.2100, -95.9561, 100, 240, 550],
  ['Midtown', 41.2591, -95.9630, 120, 270, 600],
  ['Dundee', 41.2665, -95.9890, 100, 290, 500],
  ['Benson', 41.2850, -96.0060, 100, 300, 500],
  ['Fontenelle Forest', 41.1800, -95.9170, 110, 100, 500],
  ['Lewis and Clark Monument', 41.3034, -95.8575, 90, 235, 400],
];
const HOME = { lat: 41.2565, lon: -95.9345, h: 285 };

let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }); }
catch (e) { $('msg').textContent = 'This browser has 3D graphics (WebGL) turned off, so the simulator cannot run here.'; throw e; }
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local');       // seated: your head is the origin
document.body.prepend(renderer.domElement);
const canvas = renderer.domElement;

// Picture settings. "err" is the range of map detail the frame rate governor may use: lower is sharper.
const PICTURE = {
  smooth: { scale: .9, foveation: 1, near: 700, far: 4400, err: [26, 90], aniso: 2 },
  sharp: { scale: 1.1, foveation: .6, near: 1100, far: 6200, err: [16, 64], aniso: 4 },
};
// Times of day. "tint" and "sat" grade the map photos, "lit" adds light and shade from the sun's side.
const C = h => new THREE.Color(h), sunAt = (az, el) => new THREE.Vector3(-Math.sin(az * rad) * Math.cos(el * rad), Math.sin(el * rad), Math.cos(az * rad) * Math.cos(el * rad));
const TIMES = {
  golden: { name: 'Golden hour', sun: sunAt(262, 9), haze: C('#e9bd92'), zen: C('#5681ad'), glow: C('#ff9d4a'), tint: new THREE.Vector3(1.16, .98, .8), sat: 1.08, lit: .55, night: .28, cloud: C('#ffe2c4'), shade: C('#b58f93'), wing: C('#ffe9cf') },
  day: { name: 'Midday', sun: sunAt(200, 52), haze: C('#c4d8e4'), zen: C('#3f82ba'), glow: C('#3a3a30'), tint: new THREE.Vector3(1.03, 1.02, 1), sat: 1.1, lit: .2, night: 0, cloud: C('#ffffff'), shade: C('#b9c8d6'), wing: C('#ffffff') },
  dusk: { name: 'Dusk', sun: sunAt(250, 1), haze: C('#b58a9c'), zen: C('#232f5c'), glow: C('#e2683c'), tint: new THREE.Vector3(.66, .62, .82), sat: .92, lit: .3, night: 1, cloud: C('#d9a0a0'), shade: C('#5c5a80'), wing: C('#b9a7bd') },
};
const G = { uSun: { value: new THREE.Vector3() }, uHaze: { value: C('#fff') }, uZen: { value: C('#fff') }, uGlow: { value: C('#fff') }, uTint: { value: new THREE.Vector3(1, 1, 1) }, uSat: { value: 1 }, uLit: { value: 0 }, uNear: { value: 700 }, uFar: { value: 4400 }, uEye: { value: new THREE.Vector3() }, uRing: { value: 1e6 } };
// The haze that hides distant map pieces is the same colour as the sky behind it, so nothing pops at the edge.
const AIR = `uniform vec3 uSun,uHaze,uZen,uGlow,uTint;uniform float uSat,uLit,uNear,uFar;
vec3 horizon(vec3 d){float s=max(dot(normalize(vec3(d.x,0.,d.z)),normalize(vec3(uSun.x,0.,uSun.z))),0.);s*=s;s*=s;return uHaze+uGlow*.3*s;}`;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, 1, 0.3, 14000);
const rig = new THREE.Group();
rig.add(camera); scene.add(rig);
// One wide camera stands in for both eyes when choosing tiles, which halves that work on a Quest 2.
const scout = new THREE.PerspectiveCamera(105, 1, 1, 5000);
// A second one flies a few seconds ahead, so the city there is already loading when you arrive.
const ahead = new THREE.PerspectiveCamera(80, 1.2, 1, 5000);

const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 20), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, uniforms: G,
  vertexShader: 'varying vec3 d;void main(){d=mat3(modelMatrix)*position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: AIR + `varying vec3 d;void main(){vec3 n=normalize(d);float h=max(n.y,0.);vec3 c=mix(horizon(n),uZen,1.-exp(-h*3.2));
    float s=max(dot(n,uSun),0.);float s8=s*s;s8*=s8;s8*=s8;float s64=s8*s8;s64*=s64;s64*=s64;
    c+=uGlow*(.22*s8+.45*s64)*step(-.02,n.y)+vec3(1.,.93,.8)*smoothstep(.99925,.9996,s)*1.6;gl_FragColor=vec4(c,1.);
    #include <colorspace_fragment>
    }`,
}));
sky.renderOrder = -10; sky.frustumCulled = false; rig.add(sky);

// Adds the haze, colour grade and side light to a map material.
let blend = false;                              // Google near you, our own model beyond
function air(m) {
  m.fog = false;
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, G);
    sh.vertexShader = 'varying vec3 vAir;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvAir=(modelMatrix*vec4(transformed,1.)).xyz-cameraPosition;');
    sh.fragmentShader = 'varying vec3 vAir;\n' + AIR + (blend ? RING : '') + sh.fragmentShader.replace('#include <opaque_fragment>', `
      ${blend ? 'if(past(vAir)>=grain())discard;' : ''}
      float far01=smoothstep(uNear,uFar,length(vAir));
      vec3 nrm=normalize(cross(dFdx(vAir),dFdy(vAir)));
      outgoingLight=mix(vec3(dot(outgoingLight,vec3(.2126,.7152,.0722))),outgoingLight,uSat)*uTint*(1.+uLit*(dot(nrm,uSun)*.8-.1));
      outgoingLight=mix(outgoingLight,horizon(vAir),far01);
      #include <opaque_fragment>`);
  };
  const key = blend ? 'air ring' : 'air'; m.customProgramCacheKey = () => key;
  return m;
}

/* ---------- clouds: one draw call, moved and wrapped around you by the graphics chip ---------- */
const clouds = (() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128; const g = cv.getContext('2d');
  let r = 7; const R = () => (r = r * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 70; i++) { const a = R() * 6.283, d = R() ** .7 * 34, z = 10 + R() * 18, x = 64 + Math.cos(a) * d, y = 64 + Math.sin(a) * d; const q = g.createRadialGradient(x, y, 0, x, y, z); q.addColorStop(0, 'rgba(255,255,255,.16)'); q.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = q; g.fillRect(0, 0, 128, 128); }
  const geo = new THREE.InstancedBufferGeometry(), quad = new THREE.PlaneGeometry(1, 1); geo.index = quad.index; geo.attributes.position = quad.attributes.position; geo.attributes.uv = quad.attributes.uv;
  const mid = [], off = [];
  for (let c = 0; c < 15; c++) { const x = R() * 9000, z = R() * 9000, y = 470 + R() * 330, big = .7 + R() * .8, n = 5 + Math.floor(R() * 3);
    for (let i = 0; i < n; i++) { const t = i / (n - 1) - .5; mid.push(x, y, z); off.push(t * 330 * big, (R() - .3) * 38 * big, (R() - .5) * 120 * big, (150 + R() * 80) * big * (1.15 - Math.abs(t))); } }
  geo.setAttribute('mid', new THREE.InstancedBufferAttribute(new Float32Array(mid), 3)); geo.setAttribute('off', new THREE.InstancedBufferAttribute(new Float32Array(off), 4));
  geo.instanceCount = mid.length / 3;
  const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false,
    uniforms: { ...G, map: { value: new THREE.CanvasTexture(cv) }, t: { value: 0 }, eye: { value: new THREE.Vector3() }, lit: { value: C('#fff') }, shade: { value: C('#fff') } },
    vertexShader: `attribute vec3 mid;attribute vec4 off;uniform float t,uFar;uniform vec3 eye;varying vec2 v;varying float a;
      void main(){v=uv;vec3 c=mid;c.xz=mod(c.xz+vec2(-7.,3.)*t-eye.xz,9000.)-4500.+eye.xz;c+=off.xyz;float d=distance(c,cameraPosition);
      a=smoothstep(60.,420.,d)*(1.-smoothstep(uFar*.55,min(uFar*1.05,4400.),d));vec4 p=viewMatrix*vec4(c,1.);p.xy+=position.xy*vec2(1.5,.85)*off.w;gl_Position=projectionMatrix*p;}`,
    fragmentShader: `uniform sampler2D map;uniform vec3 lit,shade;varying vec2 v;varying float a;void main(){float k=texture2D(map,v).a*a;if(k<.01)discard;
      gl_FragColor=vec4(mix(shade,lit,smoothstep(.2,.72,v.y)),k*.85);
      #include <colorspace_fragment>
      }`,
  }));
  m.frustumCulled = false; m.renderOrder = 5; m.visible = false; scene.add(m); return m;
})();

/* ---------- your shadow on the ground ---------- */
const shadow = (() => {
  const cv = document.createElement('canvas'); cv.width = 128; cv.height = 64; const g = cv.getContext('2d');
  g.filter = 'blur(3px)'; g.fillStyle = '#000'; g.beginPath(); g.moveTo(4, 36); g.quadraticCurveTo(34, 12, 58, 24); g.lineTo(64, 14); g.lineTo(70, 24); g.quadraticCurveTo(94, 12, 124, 36); g.quadraticCurveTo(92, 30, 72, 38); g.lineTo(74, 54); g.lineTo(54, 54); g.lineTo(56, 38); g.quadraticCurveTo(36, 30, 4, 36); g.fill();
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false, fog: false }));
  m.renderOrder = 4; m.visible = false; scene.add(m); return m;
})();

/* ---------- wings: a still point of reference, which helps with motion comfort ---------- */
const featherMap = (() => {                   // one grey feather, coloured per feather below
  const cv = document.createElement('canvas'); cv.width = 64; cv.height = 256; const g = cv.getContext('2d');
  const shape = () => { g.beginPath(); g.moveTo(29, 0); g.bezierCurveTo(4, 40, 4, 200, 22, 244); g.quadraticCurveTo(32, 258, 42, 242); g.bezierCurveTo(60, 200, 58, 40, 35, 0); g.closePath(); };
  shape(); g.save(); g.clip(); g.fillStyle = '#c9c9c9'; g.fillRect(0, 0, 64, 256);
  for (let y = 52; y < 236; y += 34) { const q = g.createLinearGradient(0, y - 9, 0, y + 9); q.addColorStop(0, 'rgba(60,60,60,0)'); q.addColorStop(.5, 'rgba(60,60,60,.42)'); q.addColorStop(1, 'rgba(60,60,60,0)'); g.fillStyle = q; g.fillRect(0, y - 9, 64, 18); }
  g.lineWidth = 1; for (let y = -30; y < 256; y += 3) { g.strokeStyle = y % 2 ? 'rgba(0,0,0,.13)' : 'rgba(255,255,255,.13)'; g.beginPath(); g.moveTo(0, y + 30); g.lineTo(32, y); g.lineTo(64, y + 30); g.stroke(); }
  shape(); g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 5; g.stroke();
  g.strokeStyle = 'rgba(245,235,220,.9)'; g.lineWidth = 2; g.beginPath(); g.moveTo(32, 0); g.quadraticCurveTo(35, 130, 32, 246); g.stroke(); g.restore();
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.anisotropy = 4; return t;
})();
const wingMat = new THREE.MeshBasicMaterial({ map: featherMap, vertexColors: true, side: THREE.DoubleSide, alphaTest: .45, fog: false });
const plumage = (() => {                      // small overlapping feathers that tile, for the body and leading edge
  const cv = document.createElement('canvas'); cv.width = cv.height = 256; const g = cv.getContext('2d'); g.fillStyle = '#777'; g.fillRect(0, 0, 256, 256);
  for (let r = 9; r > -4; r--) for (let c = -1; c < 9; c++) {   // tail end first, so each tip lies over the next row
    const x = c * 32 + (r & 1) * 16, y = r * 32; g.filter = `brightness(${.82 + .3 * Math.abs(Math.sin(((c + 8) % 8) * 5.1 + ((r + 8) % 8) * 9.7))})`; g.drawImage(featherMap.image, 0, 120, 64, 136, x - 6, y - 26, 44, 74); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; return t;
})();
const skinMat = new THREE.MeshBasicMaterial({ map: plumage, vertexColors: true, side: THREE.DoubleSide, fog: false });
// A row of n curved feathers. at(t) gives where each is rooted: x along the wing, z behind the leading edge.
function row(n, at, len, wid, colA, colB, spread, y, droop) {
  const pos = [], col = [], uv = [], ix = [], a = C(colA), b = C(colB), c = C('#fff'), U = 2, V = 5;
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0, L = len(t), W = wid(t), yaw = spread(t), [x0, z0] = at(t), base = pos.length / 3, vary = .9 + .16 * Math.abs(Math.sin(i * 12.9898));
    for (let v = 0; v <= V; v++) for (let u = 0; u <= U; u++) {
      const f = v / V, w = (u / U - .5) * W, along = f * L;
      pos.push(x0 + Math.sin(yaw) * along + Math.cos(yaw) * w, y + i * .0011 - droop * f * f * L - Math.abs(w) * .16, z0 + Math.cos(yaw) * along - Math.sin(yaw) * w);
      c.copy(a).lerp(b, f).multiplyScalar(vary); col.push(c.r, c.g, c.b); uv.push(u / U, f);
    }
    for (let v = 0; v < V; v++) for (let u = 0; u < U; u++) { const k = base + v * (U + 1) + u; ix.push(k, k + 1, k + U + 1, k + 1, k + U + 2, k + U + 1); }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix);
  return new THREE.Mesh(g, wingMat);
}
function shaded(g, lo, hi, k) {                // darker below, paler on top
  const p = g.attributes.position, col = [], a = C(lo), b = C(hi), c = C('#fff'); g.computeVertexNormals(); const n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) { c.copy(a).lerp(b, clamp(n.getY(i) * .5 + k, 0, 1)).multiplyScalar(.93 + .07 * Math.sin(p.getX(i) * 210) * Math.sin(p.getZ(i) * 170)); col.push(c.r, c.g, c.b); }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); return new THREE.Mesh(g, skinMat);
}
const arm = (pts, r) => { const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(p[0], .03, p[1]))), 20, r, 8), p = g.attributes.position, x1 = pts.at(-1)[0], x0 = pts[0][0];
  for (let i = 0; i < p.count; i++) { const t = (p.getX(i) - x0) / (x1 - x0); p.setY(i, .03 + (p.getY(i) - .03) * (1 - t * .45)); } const u = g.attributes.uv; for (let i = 0; i < u.count; i++) u.setXY(i, u.getY(i) * 1, u.getX(i) * 3.5); return shaded(g, '#4a3220', '#c39a70', .5); };
function makeWing(side) {
  const w = new THREE.Group(), outer = new THREE.Group();
  const inner = d => t => [-.05 + t * .79, -.11 * Math.sin(t * Math.PI / 2) + d], hand = d => t => [-.01 + t * .47, -.11 + .13 * t * t + d];
  w.add(row(11, inner(.05), t => .4 - t * .03, () => .115, '#8d6442', '#4e3525', t => .02 + t * .1, 0, .16));
  w.add(row(14, inner(.03), () => .23, () => .1, '#a3764d', '#7a5436', t => .03 + t * .08, .02, .14));
  w.add(row(17, inner(.015), () => .135, () => .078, '#b98c5f', '#94683f', t => .04 + t * .06, .036, .12));
  w.add(row(22, inner(0), () => .078, () => .055, '#cfa679', '#b0814f', () => .05, .048, .1));
  outer.add(row(10, hand(.04), t => .4 + .13 * Math.sin(t * 2.3), t => .1 - t * .025, '#6f4c33', '#1d1410', t => .13 + t * 1.12, 0, -.05));
  outer.add(row(10, hand(.025), t => .22 + t * .03, () => .082, '#94683f', '#5d3f2a', t => .12 + t * .95, .02, .04));
  outer.add(row(12, hand(.012), () => .125, () => .064, '#b98c5f', '#8d6442', t => .1 + t * .8, .036, .06));
  outer.add(row(15, hand(0), () => .07, () => .046, '#cfa679', '#b0814f', t => .1 + t * .6, .046, .06));
  w.add(arm([[-.12, .02], [.1, -.015], [.4, -.082], [.76, -.11]], .026)); outer.add(arm([[-.03, -.11], [.16, -.1], [.33, -.05], [.48, .03]], .021));
  outer.position.x = .74; w.add(outer); w.userData.outer = outer;
  const holder = new THREE.Group(); holder.add(w); holder.scale.x = side;
  holder.position.set(side * .14, -.42, -.36); holder.rotation.x = .1;
  rig.add(holder); return w;
}
const back = new THREE.SphereGeometry(1, 32, 24).scale(.125, .075, .37);
{ const q = back.attributes.position, u = back.attributes.uv; for (let i = 0; i < u.count; i++) u.setXY(i, q.getX(i) * 4.2, q.getZ(i) * 4.2); }   // lay the feathers flat along the back
const body = shaded(back, '#4a3220', '#c39a70', .45);
body.position.set(0, -.46, -.16); rig.add(body);
const wings = [makeWing(-1), makeWing(1)];

/* ---------- comfort vignette and cloud fade ---------- */
const veil = new THREE.Mesh(new THREE.SphereGeometry(8, 32, 20), new THREE.ShaderMaterial({
  side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false, fog: false,
  uniforms: { v: { value: 0 }, f: { value: 0 }, c: G.uHaze },
  vertexShader: 'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: `uniform float v,f;uniform vec3 c;varying vec3 d;void main(){float an=acos(clamp(-normalize(d).z,-1.,1.));
    float ring=v*smoothstep(.42,.78,an);vec3 col=mix(vec3(.03,.06,.09),c,f);gl_FragColor=vec4(col,max(ring,f));
    #include <colorspace_fragment>
    }`,
}));
veil.renderOrder = 50; veil.frustumCulled = false; camera.add(veil);

/* ---------- text panels in VR ---------- */
function panel(w, h, scale, order) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w * scale, h * scale),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false }));
  m.renderOrder = order; m.visible = false; rig.add(m);
  return { m, draw(fn) { const g = cv.getContext('2d'); g.clearRect(0, 0, w, h); fn(g, w, h); tex.needsUpdate = true; } };
}
const FONT = 'Overpass, system-ui, sans-serif';
const sayP = panel(1024, 512, .0019, 60); sayP.m.position.set(0, .12, -2.4);
const credP = panel(1024, 128, .0009, 61); credP.m.position.set(0, -.78, -1.25); credP.m.rotation.x = -.55;
let sayUntil = 0;
function say(text, secs = 4) {
  sayUntil = performance.now() + secs * 1000;
  $('say').textContent = text; $('say').style.opacity = 1;
  const lines = text.split('\n'), big = lines.length < 3, size = big ? 74 : 42, lh = size * 1.32;
  sayP.draw((g, w, h) => {
    g.textAlign = 'center'; g.textBaseline = 'middle';
    if (!big) { g.fillStyle = 'rgba(18,40,58,.86)'; g.beginPath(); g.roundRect(20, 10, w - 40, h - 20, 26); g.fill(); }
    lines.forEach((l, i) => {
      g.font = `${big ? 800 : 600} ${size}px ${FONT}`;
      const y = h / 2 + (i - (lines.length - 1) / 2) * lh;
      if (big) { g.lineWidth = 12; g.lineJoin = 'round'; g.strokeStyle = 'rgba(18,40,58,.75)'; g.strokeText(l, w / 2, y, w - 60); }
      g.fillStyle = '#fff'; g.fillText(l, w / 2, y, w - 90);
    });
  });
}
const HELP = ['Right stick: turn, climb, dive', 'Left stick: faster, slower, slide', 'Right trigger: fast.  Left trigger: hover', 'A / X: next or previous place', 'B: time of day', 'Y: show or hide this', 'Click right stick: smooth or stepped turns', 'Click left stick: frame rate'].join('\n');
const fpsP = panel(1024, 72, .0013, 62); fpsP.m.position.set(0, .62, -2.2);

/* ---------- time of day and picture ---------- */
const city = createCity({ scene, renderer, G, AIR });
let timeKey = 'golden', pic = PICTURE.smooth;
function setTime(k) {
  timeKey = TIMES[k] ? k : 'golden'; const t = TIMES[timeKey];
  G.uSun.value.copy(t.sun); G.uHaze.value.copy(t.haze); G.uZen.value.copy(t.zen); G.uGlow.value.copy(t.glow); G.uTint.value.copy(t.tint); G.uSat.value = t.sat; G.uLit.value = t.lit; city.U.uNight.value = t.night;
  clouds.material.uniforms.lit.value.copy(t.cloud); clouds.material.uniforms.shade.value.copy(t.shade); wingMat.color.copy(t.wing); skinMat.color.copy(t.wing);
  $('time').value = timeKey; store.set('over-omaha-time', timeKey);
}
function nextTime() { const k = Object.keys(TIMES); setTime(k[(k.indexOf(timeKey) + 1) % k.length]); if (!S.help) say(TIMES[timeKey].name, 2); }

let credText = '';
function credits() {
  const parts = (tiles?.getAttributions() ?? []).filter(a => a.type === 'string' && a.value).map(a => a.value);
  const src = tiles && S.ion ? 'Cesium ion' : '', ours = city.group.visible ? (tiles ? 'Distant city: ' : '') + CITY_CREDIT : '', title = tiles ? 'Google Maps' : 'Public map data';
  const t = [src, ...parts, ours].filter(Boolean).join('; ');
  if (t === credText) return; credText = t;
  $('cred').innerHTML = `<b>${title}</b>`; $('cred').append(t);
  credP.draw((g, w) => {
    g.shadowColor = 'rgba(18,40,58,.9)'; g.shadowBlur = 9;
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = `600 42px ${FONT}`; g.fillText(title, w / 2, 50);
    g.font = `400 24px ${FONT}`;
    let a = t, b = ''; while (g.measureText(a).width > w - 50 && a.includes(' ')) { const i = a.lastIndexOf(' '); b = a.slice(i) + b; a = a.slice(0, i); }
    g.fillText(a, w / 2, 84); g.fillText(b.trim(), w / 2, 114, w - 40);
  });
}

/* ---------- map ---------- */
const S = {
  flying: false, hold: false, ion: false, heading: 285, yawRate: 0, speed: 0, climb: 0, slide: 0,
  ground: 0, wall: 0, agl: 100, place: 0, near: -1, snap: false, phase: 0, holdT: 0, fade: 0, help: false,
};
let tiles = null, liveKey = '';
// New map pieces wait in line here, and one is handed to the graphics chip per frame. Several at once cause a hitch.
const line = [];
const oneAtATime = () => ({ name: 'ONE_AT_A_TIME', processTileModel: model => new Promise(done => line.push({ model, done })) });
function unpack() {
  if (!line.length) city.upload();
  for (let n = S.hold || !S.flying ? 6 : 1; n > 0 && line.length; n--) {
    const { model, done } = line.shift();
    model.traverse(o => {
      if (!o.material) return;
      const m = o.material.isMeshBasicMaterial ? o.material : new THREE.MeshBasicMaterial({ map: o.material.map, color: o.material.color, side: o.material.side, vertexColors: o.material.vertexColors });
      o.material = air(m);
      if (m.map) { m.map.anisotropy = pic.aniso; try { renderer.initTexture(m.map); } catch (e) { console.warn(e); } }
    });
    done();
  }
}
const draco = new DRACOLoader();
draco.setDecoderPath({ js: URL.createObjectURL(new Blob([dracoJs], { type: 'text/javascript' })), wasm: URL.createObjectURL(new Blob([dracoWasm], { type: 'application/wasm' })) });
draco.setWorkerLimit(2);

// Google sends rough shapes for distant buildings. These big structures are asked for in fine detail from anywhere in view.
const BIG = [[41.2590, -95.9374, 450], [41.2627, -95.9285, 210], [41.2668, -95.9322, 160], [41.2659, -95.9232, 170], [41.2600, -95.9630, 230], [41.2553, -95.9765, 300], [41.2515, -95.9285, 120], [41.2256, -95.9277, 130], [41.2657, -95.9722, 80], [41.2100, -95.9561, 70]];
const toGlobe = new THREE.Matrix4(), eyeDir = new THREE.Vector3(), toBig = new THREE.Vector3();
class BigThing extends SphereRegion {
  // d: distance to its edge. Shapes get coarser with distance, but far more slowly than Google's own rule.
  look() {
    this.home ??= this.sphere.center.clone(); const c = this.home; this.sphere.center.copy(c).applyMatrix4(toGlobe);   // map pieces are placed on the globe, not in our local metres
    toBig.copy(c).sub(rig.position).setY(0); const mid = toBig.length(), d = Math.max(0, mid - this.sphere.radius);
    this.errorTarget = clamp(d * .0026, 5, 12) * (pic === PICTURE.sharp ? .8 : 1);
    this.on = d < (S.mode === 'both' ? G.uRing.value : G.uFar.value) + 200 && (d < 500 || toBig.dot(eyeDir) > mid * -.1);
  }
  intersectsTile(v) { return this.on && super.intersectsTile(v); }
}
const big = BIG.map(([a, o, r]) => new BigThing({ sphere: new THREE.Sphere(toLocal(a, o).setY(60), r) }));
function closeMap() { if (tiles) { scene.remove(tiles.group); tiles.dispose(); tiles = null; liveKey = ''; credText = ''; } }
function openMap(key) {
  if (tiles && key === liveKey) return;
  closeMap();
  liveKey = key; S.ion = !/^AIza/.test(key);
  tiles = new TilesRenderer();
  tiles.registerPlugin(S.ion
    ? new CesiumIonAuthPlugin({ apiToken: key, assetId: '2275207', autoRefreshToken: true })
    : new GoogleCloudAuthPlugin({ apiToken: key, autoRefreshToken: true }));
  tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }));
  tiles.registerPlugin(new ReorientationPlugin({ lat: HOME.lat * rad, lon: HOME.lon * rad, height: HOME.h }));
  tiles.registerPlugin(new TileCompressionPlugin({ disableMipmaps: false, compressPosition: true }));
  tiles.registerPlugin(new LoadRegionPlugin({ regions: big }));
  tiles.registerPlugin(oneAtATime());
  tiles.registerPlugin(new UnloadTilesPlugin({ delay: 1500 }));
  tiles.lruCache.minBytesSize = 210e6; tiles.lruCache.maxBytesSize = 320e6;
  tiles.downloadQueue.maxJobsPerOrigin = 12; tiles.parseQueue.maxJobs = 2;
  tiles.autoDisableRendererCulling = false;       // pieces loaded for later are not drawn
  tiles.setCamera(scout); tiles.setCamera(ahead);
  tiles.addEventListener('load-root-tileset', () => { S.rooted = true; });
  tiles.addEventListener('load-error', e => { if (!S.rooted) mapFailed(e.error); });
  S.rooted = false;
  scene.add(tiles.group);
}
function mapFailed(err) {
  console.warn(err);
  const code = String(err?.message ?? '').match(/\b(4\d\d|5\d\d)\b/)?.[1];
  land(code === '429' ? 'The map service is over its limit right now. Wait a few minutes and try again.'
    : code ? 'The map service did not accept that key. Check that you copied all of it.'
    : 'Could not reach the map service. Check the connection and try again.');
  closeMap();
}

const tmp = new THREE.Vector3(), dir = new THREE.Vector3(), DOWN = new THREE.Vector3(0, -1, 0);
function toLocal(lat, lon, out) {          // metres: x west, y up, z north of downtown
  const e = out ?? new THREE.Vector3();
  const m = 111132, k = Math.cos(HOME.lat * rad) * 111413;
  return e.set(-(lon - HOME.lon) * k, 0, (lat - HOME.lat) * m);
}
const spots = PLACES.map(p => toLocal(p[1], p[2]));
const forward = (h, out) => out.set(-Math.sin(h * rad), 0, Math.cos(h * rad));

const reachable = i => S.mode !== 'model' || !city.ready || city.edge(spots[i].x, spots[i].z) > 150;   // the model covers only part of the metro so far
function goTo(i, step = 1) {
  const n = PLACES.length; i = (i + n) % n; for (let k = 0; k < n && !reachable(i); k++) i = (i + step + n) % n;
  S.place = i;
  S.pending = true; S.near = S.place;
}
function arrive() {
  const p = PLACES[S.place];
  S.pending = false; S.hold = true; S.holdT = 0; S.holdAt = 0; S.quiet = 0; S.agl = p[3];
  S.heading = p[4]; S.speed = 0; S.climb = 0; S.yawRate = 0; S.slide = 0;
  forward(S.heading, dir);
  rig.position.copy(spots[S.place]).addScaledVector(dir, -p[5]).setY(p[3] + 45);
  say(p[0] + '\nFinding the city…', 60);
}

const ray = new THREE.Raycaster(); ray.firstHitOnly = true;
function cast(from, d, far) {
  if (!tiles) return null;
  ray.set(from, d); ray.near = 0; ray.far = far;
  const hits = []; tiles.raycast(ray, hits);
  return hits.length ? hits.reduce((a, b) => a.distance < b.distance ? a : b) : null;
}
const gaps = [];
function lineUp(y) {
  if (S.mode !== 'both' || !city.ready) return; const m = city.height(rig.position.x, rig.position.z); if (m === null || Math.abs(y - m) > 25) return;
  gaps.push(y - (m - city.offset)); if (gaps.length > 60) gaps.shift(); if (gaps.length > 8) city.offset = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
}
function feelGround() {
  if (S.mode === 'model' && city.ready) { const h = city.height(rig.position.x, rig.position.z); if (h !== null) { S.ground = h; return true; } }
  if (S.mode === 'model') { S.ground = S.ground || 25; return true; }
  let hit = cast(tmp.copy(rig.position).setY(rig.position.y + 2), DOWN, 4000);
  if (!hit) hit = cast(tmp.copy(rig.position).setY(3000), DOWN, 6000);
  if (hit) { S.ground = hit.point.y; lineUp(hit.point.y); return true; }
  return false;
}

/* ---------- input ---------- */
const inp = { turn: 0, climb: 0, speed: 0, slide: 0, fast: 0, hover: 0 };
const keys = {}, nubs = [null, null], nubEl = [...document.querySelectorAll('.nub')];
let look = { x: 0, y: 0 }, was = {};
addEventListener('keydown', e => { if (S.flying) { keys[e.code] = 1; if (/Arrow|Space/.test(e.code)) e.preventDefault(); if (!e.repeat) { if (e.code === 'KeyN') goTo(S.place + 1); if (e.code === 'KeyT') nextTime(); if (e.code === 'KeyF') S.fps = !S.fps; } } });
addEventListener('keyup', e => { keys[e.code] = 0; });
addEventListener('blur', () => { for (const k in keys) keys[k] = 0; });
canvas.addEventListener('pointerdown', e => {
  if (!S.flying) return; canvas.setPointerCapture(e.pointerId);
  if (e.pointerType === 'mouse') { nubs.mouse = e.pointerId; return; }
  const i = e.clientX < innerWidth / 2 ? 0 : 1; if (nubs[i]) return;
  nubs[i] = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: 0, y: 0 };
  Object.assign(nubEl[i].style, { display: 'block', left: e.clientX + 'px', top: e.clientY + 'px' }); nubEl[i].firstChild.style.transform = '';
});
canvas.addEventListener('pointermove', e => {
  if (nubs.mouse === e.pointerId) { look.x = clamp(look.x - e.movementX * .003, -2.6, 2.6); look.y = clamp(look.y - e.movementY * .003, -1.4, 1.2); return; }
  nubs.forEach((n, i) => { if (n?.id !== e.pointerId) return;
    const dx = e.clientX - n.x0, dy = e.clientY - n.y0, l = Math.max(1, Math.hypot(dx, dy) / 50);
    n.x = dx / l / 50; n.y = dy / l / 50; nubEl[i].firstChild.style.transform = `translate(${n.x * 50}px,${n.y * 50}px)`; });
});
const lift = e => { if (nubs.mouse === e.pointerId) nubs.mouse = null; nubs.forEach((n, i) => { if (n?.id === e.pointerId) { nubs[i] = null; nubEl[i].style.display = 'none'; } }); };
canvas.addEventListener('pointerup', lift); canvas.addEventListener('pointercancel', lift);

const dead = v => Math.abs(v) < .14 ? 0 : Math.sign(v) * ((Math.abs(v) - .14) / .86) ** 1.5;
let snapReady = true;
function readInput() {
  const k = c => keys[c] ? 1 : 0;
  inp.turn = k('ArrowRight') - k('ArrowLeft'); inp.climb = k('ArrowUp') - k('ArrowDown');
  inp.speed = k('KeyW') - k('KeyS'); inp.slide = k('KeyD') - k('KeyA'); inp.fast = k('ShiftLeft') || k('ShiftRight'); inp.hover = k('Space');
  if (nubs[0]) { inp.slide += dead(nubs[0].x); inp.speed -= dead(nubs[0].y); }
  if (nubs[1]) { inp.turn += dead(nubs[1].x); inp.climb -= dead(nubs[1].y); }
  const ses = renderer.xr.getSession(); if (!ses) return;
  for (const src of ses.inputSources) {
    const gp = src.gamepad; if (!gp || gp.axes.length < 4) continue;
    const R = src.handedness === 'right', x = dead(gp.axes[2]), y = dead(gp.axes[3]), b = i => gp.buttons[i]?.value ?? 0;
    const tap = (i, fn) => { const id = src.handedness + i, on = !!gp.buttons[i]?.pressed; if (on && !was[id]) fn(); was[id] = on; };
    if (R) { inp.turn += x; inp.climb -= y; inp.fast = Math.max(inp.fast, b(0)); }
    else { inp.slide += x; inp.speed -= y; inp.hover = Math.max(inp.hover, b(0)); }
    tap(4, () => goTo(S.place + (R ? 1 : -1), R ? 1 : -1));
    tap(5, () => { if (R) nextTime(); else { S.help = !S.help; S.help ? say(HELP, 600) : say('', 0); } });
    tap(3, () => { if (R) { S.snap = !S.snap; say(S.snap ? 'Stepped turning' : 'Smooth turning', 2); } else S.fps = !S.fps; });
  }
}

/* ---------- wind ---------- */
let audio = null;
function startWind() {
  if (audio) { audio.ctx.resume(); return; }
  const AC = window.AudioContext ?? window.webkitAudioContext; if (!AC) return;
  const ctx = new AC(), len = ctx.sampleRate * 4, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
  let b = 0; for (let i = 0; i < len; i++) { b = b * .97 + (Math.random() * 2 - 1) * .03; d[i] = b * 7; }
  for (let i = 0; i < 4000; i++) { const t = i / 4000; d[i] = d[i] * t + d[len - 4000 + i] * (1 - t); }
  const src = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = buf; src.loop = true; src.loopEnd = (len - 4000) / ctx.sampleRate; lp.type = 'lowpass'; lp.frequency.value = 400; g.gain.value = 0;
  src.connect(lp).connect(g).connect(ctx.destination); src.start(); audio = { ctx, lp, g };
}

/* ---------- flight ---------- */
const LOW = 26;                                // stay above the height where 3D trees and cars look melted
let rayT = 0, slowT = 0, frameAvg = 14, errT = 0;
function step(dt) {
  readInput();
  if (S.pending) { S.fade = Math.min(1, S.fade + dt * 2.5); if (S.fade >= 1) arrive(); }
  else if (S.hold) {
    S.holdT += (performance.now() - (S.holdAt || performance.now())) / 1000; S.holdAt = performance.now(); S.fade = 1;
    const st = tiles?.stats, busy = (S.mode !== 'model' && (!st || !S.rooted || st.queued + st.downloading + st.parsing > 0)) || (S.mode === 'model' && !S.cityFailed && city.busy(rig.position));
    S.quiet = busy ? 0 : S.quiet + dt;
    if ((S.quiet > .5 && S.holdT > 1) || ((S.rooted || S.mode === 'model') && S.holdT > 16)) {
      if (feelGround()) rig.position.y = S.ground + S.agl;
      S.hold = false; S.speed = 14; say(PLACES[S.place][0], 4);
      if (!S.helped) { S.helped = true; if (renderer.xr.isPresenting) { S.help = true; say(HELP, 12); } }
    }
  } else S.fade = Math.max(0, S.fade - dt * .9);

  const still = S.hold || S.pending;
  const agl = Math.max(0, rig.position.y - S.ground);
  // Height makes the ground seem slower, so cruising speed grows with it.
  const lift = 1 + clamp(agl / 350, 0, 3);
  let want = 20 * lift * (inp.speed >= 0 ? 1 + inp.speed * 1.6 : 1 + inp.speed) * (1 + inp.fast * 3.2);
  want *= 1 - inp.hover; if (still) want = 0;
  let wantClimb = still ? 0 : inp.climb * (9 + Math.max(S.speed, 12) * .45);
  if (!still) {
    rayT -= dt;
    if (rayT <= 0 && (tiles || city.ready)) {
      const low = agl < 230; S.probe = low && !S.probe; rayT = low ? .07 : .3;
      if (!low) S.wall = 0;
      if (S.probe) {
        forward(S.heading, dir).multiplyScalar(Math.max(S.speed, 1)); dir.y = S.climb;
        const far = clamp(S.speed * 1.4, 26, 160), own = S.mode === 'model' && city.ready && city.edge(rig.position.x, rig.position.z) > 200, h = own ? city.probe(rig.position, dir.normalize(), far) : cast(tmp.copy(rig.position), dir.normalize(), far)?.distance;
        S.wall = h != null ? 1 - h / far : 0;
      } else feelGround();
    }
    if (S.wall) { want *= Math.max(0, 1 - S.wall * 1.6); wantClimb = Math.max(wantClimb, S.wall * 34); }
    const floor = LOW - agl; if (floor > 0) wantClimb = Math.max(wantClimb, floor * 4);
    if (rig.position.y > 2400) wantClimb = Math.min(wantClimb, 0);
  }
  S.speed = damp(S.speed, want, S.wall ? 5 : 1.4, dt);
  S.climb = damp(S.climb, wantClimb, S.wall ? 5 : 2.4, dt);
  S.slide = damp(S.slide, still ? 0 : inp.slide * 14 * lift, 2.5, dt);
  const stepped = S.snap && renderer.xr.isPresenting;
  S.yawRate = damp(S.yawRate, still || stepped ? 0 : inp.turn * 42, 3.2, dt);
  if (stepped && !still) { if (Math.abs(inp.turn) > .5) { if (snapReady) S.heading += Math.sign(inp.turn) * 30; snapReady = false; } else if (Math.abs(inp.turn) < .2) snapReady = true; }
  S.heading = (S.heading + S.yawRate * dt + 360) % 360;

  forward(S.heading, dir);
  rig.position.addScaledVector(dir, S.speed * dt);
  rig.position.x -= dir.z * S.slide * dt; rig.position.z += dir.x * S.slide * dt;
  rig.position.y += S.climb * dt;
  if (!still && rig.position.y < S.ground + 10) rig.position.y = S.ground + 10;
  const out = Math.hypot(rig.position.x, rig.position.z), edge = 23000;
  if (S.mode === 'model' && city.ready && !still && city.edge(rig.position.x, rig.position.z) < 60) {
    const f = city.frame, cx = f.nw[0] + f.e[0] * f.W / 2 + f.s[0] * f.H / 2 - rig.position.x, cz = f.nw[1] + f.e[1] * f.W / 2 + f.s[1] * f.H / 2 - rig.position.z, l = Math.hypot(cx, cz), k = (S.speed + 20) * dt;
    rig.position.x += cx / l * k * 1.5; rig.position.z += cz / l * k * 1.5; if (performance.now() > sayUntil) say('Edge of the model so far', 3);
  }
  if (out > edge) { rig.position.x *= edge / out; rig.position.z *= edge / out; if (performance.now() > sayUntil) say('Edge of the metro', 3); }

  // name places as you pass over them
  if (!still) {
    let near = -1, best = 420;
    spots.forEach((s, i) => { const d = Math.hypot(s.x - rig.position.x, s.z - rig.position.z); if (d < best) { best = d; near = i; } });
    if (near >= 0 && near !== S.near && !S.help) say(PLACES[near][0], 4);
    if (near >= 0) S.near = near;
  }
  veil.material.uniforms.v.value = damp(veil.material.uniforms.v.value, renderer.xr.isPresenting ? clamp(Math.abs(S.yawRate) / 42 * .85 + Math.max(0, S.speed - 90) / 160, 0, .9) : 0, 5, dt);
}
function flap(dt) {
  const effort = S.flying ? clamp(S.climb / 14, 0, 1) + inp.fast * .5 + (S.speed < 9 && !S.hold ? .5 : 0) : .12;
  S.effort = damp(S.effort ?? 0, Math.min(1, effort), 2.5, dt);
  S.phase += dt * (1.4 + S.effort * 6.5);
  const beat = Math.sin(S.phase) * (.03 + S.effort * .42), lag = Math.sin(S.phase - .9) * (.04 + S.effort * .45);
  const bank = clamp(S.yawRate / 42, -1, 1) * .16;
  wings.forEach((w, i) => { w.rotation.z = .08 + beat + (i ? -bank : bank); w.userData.outer.rotation.z = lag - .04; });
  if (audio) { const g = S.flying ? clamp(.03 + S.speed / 700 + S.effort * .035 * (1 + Math.sin(S.phase)), 0, .24) : 0;
    audio.g.gain.setTargetAtTime(g, audio.ctx.currentTime, .15); audio.lp.frequency.setTargetAtTime(260 + S.speed * 7, audio.ctx.currentTime, .2); }
}

/* ---------- frame ---------- */
let last = 0, credT = 0, fpsN = 0, fpsSum = 0, fpsWorst = 0;
const size = new THREE.Vector2(), q = new THREE.Quaternion();
function resize() { if (renderer.xr.isPresenting) return; renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.fov = innerHeight > innerWidth ? 78 : 66; camera.updateProjectionMatrix(); }
addEventListener('resize', resize); resize();
function frame(now) {
  const real = Math.min(200, now - last || 16); last = now;
  const dt = Math.min(.05, real / 1000), xr = renderer.xr.isPresenting;
  if (S.flying) step(dt);
  flap(dt);
  rig.rotation.y = Math.PI - S.heading * rad;
  if (!xr) { if (nubs.mouse == null) { look.x = damp(look.x, 0, 1.5, dt); look.y = damp(look.y, 0, 1.5, dt); } camera.rotation.set(S.flying ? look.y - .1 : -.12, look.x, 0, 'YXZ'); camera.position.set(0, 0, 0); }
  const show = S.flying || camera.aspect > 1.3;           // keep feathers off the start page text
  body.visible = show; wings.forEach(w => { w.visible = show; });
  veil.material.uniforms.f.value = S.flying ? S.fade : 0; veil.visible = S.fade > 0 || veil.material.uniforms.v.value > .01;
  rig.updateMatrixWorld();

  unpack();
  const agl = Math.max(0, rig.position.y - S.ground), high = 1 + clamp(agl / 900, 0, 1.1);   // see farther from higher up
  const reach = S.mode === 'google' ? 1 : 1.7;            // our own model is light enough to see much farther
  G.uNear.value = damp(G.uNear.value, pic.near * high * reach, 1.5, dt); G.uFar.value = damp(G.uFar.value, pic.far * high * reach, 1.5, dt); G.uEye.value.copy(rig.position);
  const inside = city.ready ? city.edge(rig.position.x, rig.position.z) : -1e9, open = 1 - THREE.MathUtils.smoothstep(inside, 150, 1300);
  G.uRing.value = pic.far * high * .95 + open * (G.uFar.value + 900);
  city.group.visible = S.flying && S.mode !== 'google' && city.ready && (S.mode === 'model' || open < .999); city.aniso = pic.aniso; city.update(rig.position, dt, now, pic === PICTURE.sharp, S.mode === 'both' ? G.uRing.value - 600 : 0);
  clouds.visible = S.flying; clouds.material.uniforms.t.value = now / 1000; clouds.material.uniforms.eye.value.copy(rig.position);
  const dark = S.flying && !S.hold ? clamp(1.15 - agl / 170, 0, 1) * .5 : 0;
  shadow.visible = dark > .01;
  if (shadow.visible) { S.shadeY = Math.abs((S.shadeY ?? S.ground) - S.ground) > 25 ? S.ground : damp(S.shadeY ?? S.ground, S.ground, 8, dt); shadow.position.set(rig.position.x, S.shadeY + .8, rig.position.z); shadow.rotation.y = rig.rotation.y; shadow.scale.setScalar(4 + agl * .06); shadow.material.opacity = dark; }
  if (tiles) tiles.group.visible = S.flying;
  if (tiles && S.flying) {
    scout.far = ahead.far = Math.min(G.uFar.value + 50, S.mode === 'both' ? G.uRing.value + 600 : 1e9);
    scout.fov = xr ? 104 : camera.fov + 4; scout.aspect = xr ? 1.05 : camera.aspect; scout.updateProjectionMatrix();
    // In a headset the camera pose arrives inside render(), so this uses the pose from one frame ago.
    camera.matrixWorld.decompose(scout.position, scout.quaternion, tmp); scout.updateMatrixWorld();
    if (xr) tiles.setResolution(scout, 1700, 1620); else { renderer.getSize(size); tiles.setResolution(scout, size.x, size.y); }
    camera.getWorldDirection(eyeDir); tiles.group.updateMatrixWorld(); toGlobe.copy(tiles.group.matrixWorld).invert(); for (const b of big) b.look();
    forward(S.heading, dir);
    ahead.position.copy(rig.position).addScaledVector(dir, Math.min(S.speed * 2.5, 450)); ahead.rotation.set(-.14, rig.rotation.y, 0, 'YXZ'); ahead.updateProjectionMatrix(); ahead.updateMatrixWorld();
    if (xr) tiles.setResolution(ahead, 1000, 830); else tiles.setResolution(ahead, size.x * .6, size.y * .6);
    // Trade detail for frame rate as needed.
    if (!S.hold) { frameAvg += (real - frameAvg) * .03; errT += dt;
      if (errT > 1.2) { errT = 0; const [lo, hi] = pic.err, bad = xr ? 14.9 : 24, good = xr ? 14.2 : 18;
        tiles.errorTarget = clamp(tiles.errorTarget * (frameAvg > bad ? 1.15 : frameAvg < good ? .95 : 1), xr ? lo : lo * .7, hi); } }
    tiles.update();
  }
  if (S.flying && (credT -= dt) < 0) { credT = 1; credits(); }
  const talking = now < sayUntil; if (!talking) { $('say').style.opacity = 0; if (S.help) S.help = false; }
  fpsN++; fpsWorst = Math.max(fpsWorst, real); fpsSum += real;
  if (fpsSum > 1000) {
    if (S.fps && S.flying) { const t = `${Math.round(fpsN * 1000 / fpsSum)} fps   slowest ${Math.round(fpsWorst)} ms   detail ${Math.round(tiles?.errorTarget ?? 0)}   pieces ${tiles?.visibleTiles.size ?? 0}   waiting ${line.length + (tiles?.stats.downloading ?? 0)}`;
      $('fps').textContent = t; if (xr) fpsP.draw((g, w, h) => { g.fillStyle = 'rgba(18,40,58,.8)'; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.font = `600 30px ${FONT}`; g.textAlign = 'center'; g.fillText(t, w / 2, 47, w - 30); }); }
    fpsN = fpsSum = fpsWorst = 0;
  }
  if (!S.fps) $('fps').textContent = '';
  fpsP.m.visible = xr && !!S.fps; sayP.m.visible = xr && talking; credP.m.visible = xr && S.flying;
  renderer.render(scene, camera);
}
renderer.setAnimationLoop(frame);

/* ---------- start, land ---------- */
PLACES.forEach((p, i) => $('place').add(new Option(p[0], i)));
$('key').value = store.get('over-omaha-key') ?? '';
function setPicture(k) { pic = PICTURE[k] ?? PICTURE.smooth; $('pic').value = pic === PICTURE.sharp ? 'sharp' : 'smooth'; store.set('over-omaha-picture', $('pic').value); if (!renderer.xr.isPresenting) { renderer.setPixelRatio(Math.min(devicePixelRatio, pic === PICTURE.sharp ? 2 : 1.5)); resize(); } }
$('time').onchange = e => setTime(e.target.value); $('pic').onchange = e => setPicture(e.target.value);
{ const c = store.get('over-omaha-city'); if (c) $('city').value = c; }
setTime(store.get('over-omaha-time') ?? 'golden'); setPicture(store.get('over-omaha-picture'));
function takeKey() {
  store.set('over-omaha-city', $('city').value); const key = $('key').value.trim();
  if ($('city').value === 'model') { $('msg').textContent = ''; return key || 'none'; }
  if (!key) { $('msg').textContent = 'Paste a map key first. The steps are below.'; document.querySelector('details').open = true; $('key').focus(); return null; }
  $('msg').textContent = ''; store.set('over-omaha-key', key); return key;
}
function takeOff(key) {
  startWind(); S.mode = $('city').value; const mix = S.mode === 'both'; if (mix !== blend) { closeMap(); blend = mix; } city.blend.value = mix ? 1 : 0; gaps.length = 0; if (S.mode !== 'both') city.offset = 0;
  if (S.mode === 'model') closeMap(); else openMap(key);
  S.cityFailed = false; if (S.mode !== 'google') city.load().catch(e => { console.warn(e); S.cityFailed = true; if (S.mode === 'model') land('The city model did not load. Check the connection and try again.'); });
  if (tiles) tiles.errorTarget = renderer.xr.isPresenting ? pic.err[0] * 1.5 : 22; frameAvg = 14;
  $('start').hidden = true; $('hud').hidden = false; S.flying = true; S.fade = 1; S.near = -1;
  goTo(+$('place').value);
}
function land(why = '') {
  S.flying = false; S.hold = S.pending = false; S.fade = 0; S.yawRate = 0; sayUntil = 0;
  $('start').hidden = false; $('hud').hidden = true; $('msg').textContent = why;
  renderer.xr.getSession()?.end().catch(() => {});
}
$('flat').onclick = () => { const k = takeKey(); if (k) takeOff(k); };
$('next').onclick = () => goTo(S.place + 1);
$('quit').onclick = () => land();
$('vr').onclick = async () => {
  const key = takeKey(); if (!key) return;
  $('vr').disabled = true;
  try {
    const ses = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] });
    ses.addEventListener('end', () => { Scheduler.setXRSession(null); $('vr').disabled = false; if (S.flying) land(); resize(); });
    renderer.xr.setFramebufferScaleFactor(pic.scale);
    await renderer.xr.setSession(ses);
    Scheduler.setXRSession(ses);
    renderer.xr.setFoveation(pic.foveation);
    if (ses.supportedFrameRates?.includes(72)) ses.updateTargetFrameRate(72).catch(() => {});
    takeOff(key);
  } catch (e) { console.warn(e); $('vr').disabled = false; $('msg').textContent = 'VR did not start. Close other VR apps and try again.'; }
};
navigator.xr?.isSessionSupported('immersive-vr').then(ok => { if (ok && !isPhone) $('vr').hidden = false; else $('flat').classList.add('main'); }).catch(() => {});
if (!navigator.xr) $('flat').classList.add('main');
document.fonts?.load(`800 40px Overpass`).catch(() => {});
window.overOmaha = { S, inp, city, G, setTime, line, clouds, shadow, rig, camera, renderer, PLACES, spots, get tiles() { return tiles; } };
