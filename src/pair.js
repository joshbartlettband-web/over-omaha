// Copies the map key from a phone to a headset. The phone shows a six-digit code and waits; the headset types it.
// The phone is the one that waits because a headset goes to sleep when it is lifted off.
// Messages pass through public MQTT brokers. The key is encrypted for the headset that asks (ECDH, then AES-GCM).
const $ = id => document.getElementById(id);
const ua = navigator.userAgent;
export const isHeadset = /OculusBrowser|Quest/.test(ua) || new URLSearchParams(location.search).has('headset');
export const isPhone = !isHeadset && /Android|iPhone|iPad|Mobile/.test(ua);
const store = k => { try { localStorage.setItem('over-omaha-key', k); } catch { /* private mode */ } };
const note = t => { $('pairmsg').textContent = t; };
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))), un64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const rnd = () => crypto.getRandomValues(new Uint32Array(2)).join('');
const newKeys = () => crypto.subtle.generateKey(CURVE, false, ['deriveKey']);
const pubOf = async k => b64(await crypto.subtle.exportKey('raw', k.publicKey));
const shared = async (mine, theirs) => crypto.subtle.deriveKey({ name: 'ECDH', public: await crypto.subtle.importKey('raw', un64(theirs), CURVE, false, []) }, mine.privateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

// Public MQTT brokers, all used at once so that any one of them is enough.
const BROKERS = ['wss://mqtt.eclipseprojects.io/mqtt', 'wss://public:public@public.cloud.shiftr.io', 'wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt'];
const enc = new TextEncoder(), dec = new TextDecoder();
const str = t => { const b = enc.encode(t); return [b.length >> 8, b.length & 255, ...b]; };
function packet(type, body) { const len = []; let n = body.length; do { len.push(n % 128 + (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return new Uint8Array([type, ...len, ...body]); }
// The small part of MQTT 3.1.1 this needs: connect, subscribe, publish, ping.
function broker(url, topic, onUp, onMail) {
  let ws, beat, again, dead = false, ready = false;
  const at = new URL(url), login = at.username ? [...str(at.username), ...str(at.password)] : [];
  at.username = at.password = '';
  const open = () => {
    if (dead) return; let buf = [];
    try { ws = new WebSocket(at.href, 'mqtt'); } catch { return; }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => ws.send(packet(0x10, [...str('MQTT'), 4, login.length ? 0xC2 : 2, 0, 40, ...str('oo' + rnd()), ...login]));
    ws.onmessage = e => {
      buf.push(...new Uint8Array(e.data));
      for (;;) {
        let len = 0, mul = 1, i = 1, b; if (buf.length < 2) return;
        do { b = buf[i++]; if (b === undefined) return; len += (b & 127) * mul; mul *= 128; } while (b & 128);
        if (buf.length < i + len) return;
        const type = buf[0] >> 4, body = buf.slice(i, i + len); buf = buf.slice(i + len);
        if (type === 2 && body[1] === 0) ws.send(packet(0x82, [0, 1, ...str(topic), 0]));
        if (type === 9 && body[2] < 128) { ready = true; clearInterval(beat); beat = setInterval(() => ws.readyState === 1 && ws.send(packet(0xC0, [])), 20000); onUp(); }
        if (type === 3) { try { onMail(JSON.parse(dec.decode(new Uint8Array(body.slice(2 + body[0] * 256 + body[1]))))); } catch { /* not ours */ } }
      }
    };
    ws.onclose = () => { ready = false; clearInterval(beat); if (!dead) again = setTimeout(open, 2000); };
  };
  open();
  return { send(to, m) { if (ready && ws.readyState === 1) ws.send(packet(0x30, [...str(to), ...enc.encode(JSON.stringify(m))])); }, close() { dead = true; clearTimeout(again); clearInterval(beat); ws?.close(); } };
}
function listen(topic, onUp, onMail) {
  const all = BROKERS.map(u => broker(u, topic, onUp, onMail));
  return { send: (to, m) => all.forEach(b => b.send(to, m)), close: () => all.forEach(b => b.close()) };
}
const box = async (code, side) => 'over-omaha/' + b64(await crypto.subtle.digest('SHA-256', enc.encode(`over-omaha ${code} ${side}`))).replace(/[^\w]/g, '').slice(0, 24);
let link = null, timers = [], lock = null, run = 0;
function stop() { run++; timers.forEach(clearTimeout); timers = []; link?.close(); link = null; lock?.release().catch(() => {}); lock = null; $('code').textContent = ''; }
const later = (f, ms) => timers.push(setTimeout(f, ms));
const awake = async () => { try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed */ } };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && link && !isHeadset) awake(); });

async function offer() {                                // phone
  const key = $('key').value.trim();
  if (!key) { note('Paste the map key above first.'); $('key').focus(); return; }
  stop(); store(key); const me = run; note('Getting a code…');
  const code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000), mine = await newKeys(), pub = await pubOf(mine);
  const here = await box(code, 'phone'), there = await box(code, 'headset');
  if (me !== run) return;
  let up = false, asker = null, reply = null;
  link = listen(here, () => {
    if (up || me !== run) return; up = true;
    $('code').textContent = code.slice(0, 3) + ' ' + code.slice(3);
    note('In the headset, open this same page, press "Get key from my phone" and type this code. Keep this page open.');
  }, async m => {
    if (me !== run) return;
    if (m.got === pub && m.from === asker) { stop(); note('The headset has the key. Press Fly in VR there.'); return; }
    if (typeof m.pub !== 'string' || (asker && asker !== m.pub)) return;    // one headset per code
    asker = m.pub;
    try {
      reply ??= (async () => { const iv = crypto.getRandomValues(new Uint8Array(12)); return { to: asker, pub, iv: b64(iv), data: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await shared(mine, asker), enc.encode(key))) }; })();
      const r = await reply; if (me === run) { note('The headset asked. Sending the key…'); link.send(there, r); }
    } catch (e) { console.warn(e); asker = reply = null; }
  });
  awake();
  later(() => { if (!up) { stop(); note('Could not get a code. Check the connection and try again.'); } }, 15000);
  later(() => { stop(); note('That code expired. Tap the button for a new one.'); }, 6e5);
}
let myKeys = null;
async function fetchKey() {                            // headset
  const code = $('codein').value.replace(/\D/g, '');
  if (code.length !== 6) { note('Type the six digits shown on your phone.'); $('codein').focus(); return; }
  stop(); const me = run; note('Asking your phone…');
  const mine = await (myKeys ??= newKeys()), pub = await pubOf(mine), here = await box(code, 'headset'), there = await box(code, 'phone');
  if (me !== run) return;
  let up = false, done = false;
  const ask = () => { if (me === run && !done) link.send(there, { pub }); };
  link = listen(here, () => { up = true; ask(); }, async m => {
    if (me !== run || done || m.to !== pub) return;
    try {
      const key = dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un64(m.iv) }, await shared(mine, m.pub), un64(m.data))).trim();
      if (me !== run || done || !/^[\w.-]{20,3000}$/.test(key)) return;
      done = true; link.send(there, { got: m.pub, from: pub });
      $('key').value = key; store(key); $('sendrow').hidden = true; note('Got the key. Press Fly in VR.');
      timers.forEach(clearTimeout); timers = []; later(stop, 1500);
    } catch (e) { console.warn(e); }
  });
  for (let t = 2500; t < 24000; t += 2500) later(ask, t);
  later(() => { stop(); note(up ? 'No answer from your phone. Check that it still shows this code, or get a new code there.' : 'Could not reach any message service from here. Check the headset’s Wi-Fi.'); }, 25000);
}
$('pair').textContent = isHeadset ? 'Get key from my phone' : 'Send key to headset';
$('pair').onclick = () => { if (isHeadset) { $('sendrow').hidden = false; $('codein').focus(); } else offer().catch(() => note('Could not get a code. Try again.')); };
$('send').onclick = fetchKey;
$('codein').onkeydown = e => { if (e.key === 'Enter') fetchKey(); };
