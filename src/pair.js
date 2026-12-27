// Copies the map key from a phone to a headset. The phone shows a six-digit code and waits; the headset types it.
// The phone is the one that waits because a headset goes to sleep when it is lifted off.
// Messages pass through the public PeerJS relay. The key is encrypted for the headset that asks (ECDH, then AES-GCM).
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

// A line to the relay that reconnects by itself, for example after the phone screen turns off.
function line(id, on) {
  const token = rnd(); let ws, beat, dead = false, wait = 0;
  const open = () => {
    if (dead) return;
    ws = new WebSocket(`wss://0.peerjs.com/peerjs?key=peerjs&id=${id}&token=${token}&version=1.5.4`);
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } on(m); };
    ws.onopen = () => { beat = setInterval(() => ws.readyState === 1 && ws.send('{"type":"HEARTBEAT"}'), 5000); };
    ws.onclose = () => { clearInterval(beat); if (!dead) { on({ type: 'DOWN' }); wait = setTimeout(open, 1500); } };
  };
  open();
  return { send: (type, dst, payload) => ws.readyState === 1 && ws.send(JSON.stringify({ type, dst, payload })), close() { dead = true; clearTimeout(wait); clearInterval(beat); ws.close(); } };
}
let link = null, timers = [], lock = null, run = 0;
function stop() { run++; timers.forEach(clearTimeout); timers = []; link?.close(); link = null; lock?.release().catch(() => {}); lock = null; $('code').textContent = ''; }
const later = (f, ms) => timers.push(setTimeout(f, ms));
const awake = async () => { try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed */ } };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && link && !isHeadset) awake(); });

async function offer(tries = 0) {                      // phone
  const key = $('key').value.trim();
  if (!key) { note('Paste the map key above first.'); $('key').focus(); return; }
  stop(); store(key); const me = run; note('Getting a code…');
  const code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000), mine = await newKeys(), pub = await pubOf(mine);
  if (me !== run) return;
  let up = false;
  link = line('over-omaha-' + code, async m => {
    if (me !== run) return;
    if (m.type === 'OPEN' && !up) { up = true; $('code').textContent = code.slice(0, 3) + ' ' + code.slice(3); note('In the headset, open this same page, press "Get key from my phone" and type this code. Keep this page open.'); }
    if (m.type === 'ID-TAKEN' && !up && tries < 4) offer(tries + 1);
    if (m.type !== 'OFFER' || !m.payload) return;
    if (m.payload.got) { stop(); note('The headset has the key. Press Fly in VR there.'); return; }
    if (typeof m.payload.pub !== 'string') return;
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12)), data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await shared(mine, m.payload.pub), new TextEncoder().encode(key));
      link?.send('ANSWER', m.src, { pub, iv: b64(iv), data: b64(data) });
    } catch (e) { console.warn(e); }
  });
  awake();
  later(() => { if (!up) { stop(); note('Could not get a code. Check the connection and try again.'); } }, 15000);
  later(() => { stop(); note('That code expired. Tap the button for a new one.'); }, 6e5);
}
async function fetchKey() {                            // headset
  const code = $('codein').value.replace(/\D/g, '');
  if (code.length !== 6) { note('Type the six digits shown on your phone.'); $('codein').focus(); return; }
  stop(); const me = run; note('Asking your phone…');
  const mine = await newKeys(), pub = await pubOf(mine), dst = 'over-omaha-' + code;
  if (me !== run) return;
  let up = false;
  const ask = () => { if (me !== run) return; link.send('OFFER', dst, { pub }); later(ask, 3000); };
  link = line('over-omaha-h' + rnd(), async m => {
    if (me !== run) return;
    if (m.type === 'OPEN' && !up) { up = true; ask(); }
    if (m.type !== 'ANSWER' || m.src !== dst || !m.payload?.data) return;
    try {
      const key = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un64(m.payload.iv) }, await shared(mine, m.payload.pub), un64(m.payload.data))).trim();
      if (me !== run || !/^[\w.-]{20,3000}$/.test(key)) return;
      $('key').value = key; store(key); link.send('OFFER', dst, { got: 1 });
      run++; timers.forEach(clearTimeout); timers = []; later(stop, 1500);
      $('sendrow').hidden = true; note('Got the key. Press Fly in VR.');
    } catch (e) { console.warn(e); }
  });
  later(() => { stop(); note(up ? 'No answer. Check the digits, and that your phone still shows the code.' : 'Could not connect. Check the headset’s Wi-Fi and try again.'); }, 20000);
}
$('pair').textContent = isHeadset ? 'Get key from my phone' : 'Send key to headset';
$('pair').onclick = () => { if (isHeadset) { $('sendrow').hidden = false; $('codein').focus(); } else offer(); };
$('send').onclick = fetchKey;
$('codein').onkeydown = e => { if (e.key === 'Enter') fetchKey(); };
