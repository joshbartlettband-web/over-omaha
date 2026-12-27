import { isPhone } from './pair.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer, Scheduler } from '3d-tiles-renderer';
import { CesiumIonAuthPlugin, GoogleCloudAuthPlugin } from '3d-tiles-renderer/core/plugins';
import { GLTFExtensionsPlugin, ReorientationPlugin, TileCompressionPlugin, UnloadTilesPlugin } from '3d-tiles-renderer/plugins';
import dracoJs from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js.txt';
import dracoWasm from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm';

const $ = id => document.getElementById(id), rad = Math.PI / 180;
const { clamp, damp } = THREE.MathUtils;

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
renderer.xr.setFramebufferScaleFactor(0.9);
document.body.prepend(renderer.domElement);
const canvas = renderer.domElement;

const HAZE = new THREE.Color('#c4d8e4');
const scene = new THREE.Scene();
scene.background = HAZE;
scene.fog = new THREE.Fog(HAZE, 2500, 9500);
const camera = new THREE.PerspectiveCamera(70, 1, 0.3, 11000);
const rig = new THREE.Group();
rig.add(camera); scene.add(rig);
// One wide camera stands in for both eyes when choosing tiles, which halves that work on a Quest 2.
const scout = new THREE.PerspectiveCamera(105, 1, 1, 9500);

/* ---------- sky ---------- */
const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 24, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
  uniforms: { a: { value: HAZE }, b: { value: new THREE.Color('#4f8fc0') } },
  vertexShader: 'varying float h;void main(){h=normalize(position).y;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: 'uniform vec3 a,b;varying float h;void main(){gl_FragColor=vec4(mix(a,b,pow(clamp(h,0.,1.),.6)),1.);\n#include <colorspace_fragment>\n}',
}));
sky.renderOrder = -10; sky.frustumCulled = false; rig.add(sky);

/* ---------- wings: a still point of reference, which helps with motion comfort ---------- */
function feather(len, wid) {
  const s = new THREE.Shape();
  s.moveTo(-wid * .3, 0); s.quadraticCurveTo(-wid * .62, len * .6, -wid * .2, len * .96);
  s.quadraticCurveTo(0, len * 1.02, wid * .2, len * .94); s.quadraticCurveTo(wid * .55, len * .5, wid * .3, 0);
  return new THREE.ShapeGeometry(s, 5);
}
function feathers(n, x0, x1, len, wid, colA, colB, spread, y, tipDark) {
  const pos = [], col = [], a = new THREE.Color(colA), b = new THREE.Color(colB), c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0, L = len(t), g = feather(L, wid).toNonIndexed();
    g.rotateX(Math.PI / 2); g.rotateY(spread(t));
    g.translate(x0 + (x1 - x0) * t, y + i * .0016, 0);
    const p = g.attributes.position, u = g.attributes.uv;
    for (let k = 0; k < p.count; k++) {
      const along = clamp(u.getY(k) / L, 0, 1), bar = Math.sin(along * 26) > .55 ? .84 : 1;
      c.copy(a).lerp(b, tipDark ? along : 1 - along).multiplyScalar(bar * (.92 + .08 * (i % 2)));
      pos.push(p.getX(k), p.getY(k), p.getZ(k)); col.push(c.r, c.g, c.b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return new THREE.Mesh(g, wingMat);
}
function arm(x0, x1, r0, r1) {
  const g = new THREE.CylinderGeometry(r1, r0, x1 - x0, 10, 6).rotateZ(-Math.PI / 2).translate((x0 + x1) / 2, 0, 0);
  const p = g.attributes.position, col = [], a = new THREE.Color('#7d5639'), b = new THREE.Color('#d2ad80'), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { c.copy(a).lerp(b, clamp(p.getY(i) / r0 * .5 + .5, 0, 1)); col.push(c.r, c.g, c.b); }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.scale(1, .75, 1).translate(0, .026, .008);
  return new THREE.Mesh(g, wingMat);
}
const wingMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: false });
function makeWing(side) {
  const w = new THREE.Group(), outer = new THREE.Group();
  w.add(feathers(9, .1, .74, t => .4 - t * .02, .115, '#8a6343', '#4b3223', t => .04 + t * .06, 0, true));
  w.add(feathers(11, .06, .76, () => .2, .09, '#a87b53', '#6d4a30', t => .05, .022, true));
  w.add(feathers(12, .05, .77, () => .1, .08, '#c39a6c', '#8a6343', () => .08, .042, true));
  outer.add(feathers(9, 0, .44, t => .42 + t * .1, .1, '#6d4a30', '#20160f', t => .1 + t * 1.05, 0, true));
  outer.add(feathers(8, 0, .42, t => .2 + t * .04, .085, '#a87b53', '#5b3c28', t => .1 + t * .8, .022, true));
  outer.add(feathers(7, 0, .42, () => .1, .075, '#c39a6c', '#8a6343', t => .1 + t * .6, .042, true));
  // small overlapping feathers and a rounded leading edge hide the quill ends
  w.add(feathers(22, .03, .77, () => .055, .05, '#d2ad80', '#a87b53', () => .05, .05, true));
  outer.add(feathers(13, 0, .43, () => .055, .046, '#d2ad80', '#a87b53', t => .1 + t * .5, .05, true));
  w.add(arm(-.1, .78, .034, .03)); outer.add(arm(-.03, .47, .03, .012));
  outer.position.x = .74; w.add(outer);
  w.userData.outer = outer;
  const holder = new THREE.Group(); holder.add(w); holder.scale.x = side;
  holder.position.set(side * .14, -.42, -.42); holder.rotation.x = .1;
  rig.add(holder);
  return w;
}
{ const g = new THREE.SphereGeometry(1, 24, 16), p = g.attributes.position, col = [], a = new THREE.Color('#5b3c28'), b = new THREE.Color('#c39a6c'), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { c.copy(a).lerp(b, clamp(p.getY(i) * .6 + .4, 0, 1)); col.push(c.r, c.g, c.b); }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.scale(.17, .09, .42);
  const body = new THREE.Mesh(g, wingMat); body.position.set(0, -.45, -.16); rig.add(body); wingMat.userData.body = body; }
const wings = [makeWing(-1), makeWing(1)];

/* ---------- comfort vignette and cloud fade ---------- */
const veil = new THREE.Mesh(new THREE.SphereGeometry(8, 32, 20), new THREE.ShaderMaterial({
  side: THREE.BackSide, transparent: true, depthTest: false, depthWrite: false, fog: false,
  uniforms: { v: { value: 0 }, f: { value: 0 }, c: { value: HAZE } },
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
const HELP = ['Right stick: turn, climb, dive', 'Left stick: faster, slower, slide', 'Right trigger: fast', 'Left trigger: hover', 'A / X: next or previous place', 'B / Y: show or hide this', 'Click a stick: smooth or stepped turns'].join('\n');

let credText = '';
function credits() {
  const parts = (tiles?.getAttributions() ?? []).filter(a => a.type === 'string' && a.value).map(a => a.value);
  const src = S.ion ? 'Cesium ion' : '';
  const t = [src, ...parts].filter(Boolean).join('; ');
  if (t === credText) return; credText = t;
  $('cred').innerHTML = '<b>Google Maps</b>'; $('cred').append(t);
  credP.draw((g, w) => {
    g.shadowColor = 'rgba(18,40,58,.9)'; g.shadowBlur = 9;
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = `600 42px ${FONT}`; g.fillText('Google Maps', w / 2, 50);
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
const mats = new Map();
function basic(m) {                       // lit materials cost more and the photos already contain the light
  if (m.isMeshBasicMaterial) return m;
  if (!mats.has(m)) mats.set(m, new THREE.MeshBasicMaterial({ map: m.map, color: m.color, side: m.side }));
  return mats.get(m);
}
const draco = new DRACOLoader();
draco.setDecoderPath({ js: URL.createObjectURL(new Blob([dracoJs], { type: 'text/javascript' })), wasm: URL.createObjectURL(new Blob([dracoWasm], { type: 'application/wasm' })) });
draco.setWorkerLimit(2);

function openMap(key) {
  if (tiles && key === liveKey) return;
  if (tiles) { scene.remove(tiles.group); tiles.dispose(); }
  liveKey = key; S.ion = !/^AIza/.test(key);
  tiles = new TilesRenderer();
  tiles.registerPlugin(S.ion
    ? new CesiumIonAuthPlugin({ apiToken: key, assetId: '2275207', autoRefreshToken: true })
    : new GoogleCloudAuthPlugin({ apiToken: key, autoRefreshToken: true }));
  tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }));
  tiles.registerPlugin(new ReorientationPlugin({ lat: HOME.lat * rad, lon: HOME.lon * rad, height: HOME.h }));
  tiles.registerPlugin(new TileCompressionPlugin({ generateNormals: false }));
  tiles.registerPlugin(new UnloadTilesPlugin({ delay: 1500 }));
  tiles.lruCache.minBytesSize = 170e6; tiles.lruCache.maxBytesSize = 260e6;
  tiles.downloadQueue.maxJobsPerOrigin = 12; tiles.parseQueue.maxJobs = 2;
  tiles.setCamera(scout);
  tiles.addEventListener('load-model', ({ scene: s }) => s.traverse(o => {
    if (o.material) { const m = basic(o.material); if (m !== o.material) o.material = m; }
  }));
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
  if (tiles) { scene.remove(tiles.group); tiles.dispose(); tiles = null; liveKey = ''; }
}

const tmp = new THREE.Vector3(), dir = new THREE.Vector3(), DOWN = new THREE.Vector3(0, -1, 0);
function toLocal(lat, lon, out) {          // metres: x west, y up, z north of downtown
  const e = out ?? new THREE.Vector3();
  const m = 111132, k = Math.cos(HOME.lat * rad) * 111413;
  return e.set(-(lon - HOME.lon) * k, 0, (lat - HOME.lat) * m);
}
const spots = PLACES.map(p => toLocal(p[1], p[2]));
const forward = (h, out) => out.set(-Math.sin(h * rad), 0, Math.cos(h * rad));

function goTo(i) {
  S.place = (i + PLACES.length) % PLACES.length;
  S.pending = true; S.near = S.place;
}
function arrive() {
  const p = PLACES[S.place];
  S.pending = false; S.hold = true; S.holdT = 0; S.quiet = 0; S.agl = p[3];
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
function feelGround() {
  let hit = cast(tmp.copy(rig.position).setY(rig.position.y + 2), DOWN, 4000);
  if (!hit) hit = cast(tmp.copy(rig.position).setY(3000), DOWN, 6000);
  if (hit) { S.ground = hit.point.y; return true; }
  return false;
}

/* ---------- input ---------- */
const inp = { turn: 0, climb: 0, speed: 0, slide: 0, fast: 0, hover: 0 };
const keys = {}, nubs = [null, null], nubEl = [...document.querySelectorAll('.nub')];
let look = { x: 0, y: 0 }, was = {};
addEventListener('keydown', e => { if (S.flying) { keys[e.code] = 1; if (/Arrow|Space/.test(e.code)) e.preventDefault(); if (e.code === 'KeyN' && !e.repeat) goTo(S.place + 1); } });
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
    tap(4, () => goTo(S.place + (R ? 1 : -1)));
    tap(5, () => { S.help = !S.help; S.help ? say(HELP, 600) : say('', 0); });
    tap(3, () => { S.snap = !S.snap; say(S.snap ? 'Stepped turning' : 'Smooth turning', 2); });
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
let rayT = 0, slowT = 0, frameAvg = 14, errT = 0;
function step(dt) {
  readInput();
  if (S.pending) { S.fade = Math.min(1, S.fade + dt * 2.5); if (S.fade >= 1) arrive(); }
  else if (S.hold) {
    S.holdT += dt; S.fade = 1;
    const st = tiles?.stats, busy = !st || !S.rooted || st.queued + st.downloading + st.parsing > 0;
    S.quiet = busy ? 0 : S.quiet + dt;
    if ((S.quiet > .5 && S.holdT > 1) || (S.rooted && S.holdT > 14)) {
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
    if (rayT <= 0 && tiles) {
      rayT = .12; feelGround(); S.wall = 0;
      if (agl < 230) {
        forward(S.heading, dir).multiplyScalar(Math.max(S.speed, 1)); dir.y = S.climb;
        const far = clamp(S.speed * 1.4, 18, 160), h = cast(tmp.copy(rig.position), dir.normalize(), far);
        if (h) S.wall = 1 - h.distance / far;
      }
    }
    if (S.wall) { want *= Math.max(0, 1 - S.wall * 1.6); wantClimb = Math.max(wantClimb, S.wall * 34); }
    const floor = 9 - agl; if (floor > 0) wantClimb = Math.max(wantClimb, floor * 4);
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
  if (!still && rig.position.y < S.ground + 3) rig.position.y = S.ground + 3;
  const out = Math.hypot(rig.position.x, rig.position.z), edge = 23000;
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
let last = 0, credT = 0;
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
  wingMat.userData.body.visible = show; wings.forEach(w => { w.visible = show; });
  veil.material.uniforms.f.value = S.flying ? S.fade : 0; veil.visible = S.fade > 0 || veil.material.uniforms.v.value > .01;
  rig.updateMatrixWorld();

  if (tiles) tiles.group.visible = S.flying;
  if (tiles && S.flying) {
    scout.fov = xr ? 104 : camera.fov + 4; scout.aspect = xr ? 1.05 : camera.aspect; scout.updateProjectionMatrix();
    // In a headset the camera pose arrives inside render(), so this uses the pose from one frame ago.
    camera.matrixWorld.decompose(scout.position, scout.quaternion, tmp); scout.updateMatrixWorld();
    if (xr) tiles.setResolution(scout, 1700, 1620); else { renderer.getSize(size); tiles.setResolution(scout, size.x, size.y); }
    // Trade detail for frame rate as needed.
    if (!S.hold) { frameAvg += (real - frameAvg) * .03; errT += dt;
      if (errT > 1.5) { errT = 0; const lo = xr ? 22 : 14, hi = xr ? 80 : 50, bad = xr ? 15.5 : 24, good = xr ? 14.3 : 18;
        tiles.errorTarget = clamp(tiles.errorTarget * (frameAvg > bad ? 1.12 : frameAvg < good ? .95 : 1), lo, hi); } }
    tiles.update();
    if ((credT -= dt) < 0) { credT = 1; credits(); }
  }
  const talking = now < sayUntil; if (!talking) { $('say').style.opacity = 0; if (S.help) S.help = false; }
  sayP.m.visible = xr && talking; credP.m.visible = xr && S.flying;
  renderer.render(scene, camera);
}
renderer.setAnimationLoop(frame);

/* ---------- start, land ---------- */
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
PLACES.forEach((p, i) => $('place').add(new Option(p[0], i)));
$('key').value = store.get('over-omaha-key') ?? '';
function takeKey() {
  const key = $('key').value.trim();
  if (!key) { $('msg').textContent = 'Paste a map key first. The steps are below.'; document.querySelector('details').open = true; $('key').focus(); return null; }
  $('msg').textContent = ''; store.set('over-omaha-key', key); return key;
}
function takeOff(key) {
  startWind(); openMap(key);
  tiles.errorTarget = renderer.xr.isPresenting ? 40 : 22;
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
    await renderer.xr.setSession(ses);
    Scheduler.setXRSession(ses);
    renderer.xr.setFoveation(1);
    if (ses.supportedFrameRates?.includes(72)) ses.updateTargetFrameRate(72).catch(() => {});
    takeOff(key);
  } catch (e) { console.warn(e); $('vr').disabled = false; $('msg').textContent = 'VR did not start. Close other VR apps and try again.'; }
};
navigator.xr?.isSessionSupported('immersive-vr').then(ok => { if (ok && !isPhone) $('vr').hidden = false; else $('flat').classList.add('main'); }).catch(() => {});
if (!navigator.xr) $('flat').classList.add('main');
document.fonts?.load(`800 40px Overpass`).catch(() => {});
window.overOmaha = { S, inp, rig, camera, renderer, PLACES, spots, get tiles() { return tiles; } };
