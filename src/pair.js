// Copies the map key from a phone to a headset. The phone shows a six-digit code and waits; the headset types it.
// The phone is the one that waits because a headset goes to sleep when it is lifted off.
// Messages pass through ntfy.sh, a public relay. The key is encrypted for the headset that asks (ECDH, then AES-GCM).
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

// Two mailboxes per code on ntfy.sh. Mail is kept for a while, so a phone or headset that dozes off still gets it.
const HOST = 'https://ntfy.sh/', box = (code, side) => `over-omaha-${code}-${side}`;
function listen(topic, onOpen, onMail) {
  const es = new EventSource(`${HOST}${topic}/sse?since=10m`);
  es.addEventListener('open', onOpen);
  es.onmessage = e => { try { const m = JSON.parse(e.data); if (m.event === 'message') onMail(JSON.parse(m.message)); } catch { /* not ours */ } };
  return es;
}
const mail = (topic, body) => fetch(HOST + topic, { method: 'POST', body: JSON.stringify(body) }).then(r => { if (!r.ok) throw new Error('relay ' + r.status); });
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
  if (me !== run) return;
  let up = false; const seen = new Set();
  link = listen(box(code, 'phone'), () => {
    if (up || me !== run) return; up = true;
    $('code').textContent = code.slice(0, 3) + ' ' + code.slice(3);
    note('In the headset, open this same page, press "Get key from my phone" and type this code. Keep this page open.');
  }, async m => {
    if (me !== run) return;
    if (m.got === pub) { stop(); note('The headset has the key. Press Fly in VR there.'); return; }
    if (typeof m.pub !== 'string' || seen.has(m.pub) || seen.size > 20) return;
    seen.add(m.pub);
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12)), data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await shared(mine, m.pub), new TextEncoder().encode(key));
      await mail(box(code, 'headset'), { to: m.pub, pub, iv: b64(iv), data: b64(data) });
    } catch (e) { console.warn(e); seen.delete(m.pub); if (me === run) note(`The headset asked, but the key could not be sent (${e.message}). Press Get key there again.`); }
  });
  awake();
  later(() => { if (!up) { stop(); note('Could not get a code. Check the connection and try again.'); } }, 15000);
  later(() => { stop(); note('That code expired. Tap the button for a new one.'); }, 6e5);
}
async function fetchKey() {                            // headset
  const code = $('codein').value.replace(/\D/g, '');
  if (code.length !== 6) { note('Type the six digits shown on your phone.'); $('codein').focus(); return; }
  stop(); const me = run; note('Asking your phone…');
  const mine = await newKeys(), pub = await pubOf(mine);
  if (me !== run) return;
  link = listen(box(code, 'headset'), () => {}, async m => {
    if (me !== run || m.to !== pub) return;
    try {
      const key = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un64(m.iv) }, await shared(mine, m.pub), un64(m.data))).trim();
      if (me !== run || !/^[\w.-]{20,3000}$/.test(key)) return;
      stop(); $('key').value = key; store(key);
      $('sendrow').hidden = true; note('Got the key. Press Fly in VR.');
      mail(box(code, 'phone'), { got: m.pub }).catch(() => {});
    } catch (e) { console.warn(e); }
  });
  mail(box(code, 'phone'), { pub }).catch(e => {
    if (me !== run) return; console.warn(e); stop(); note(`Could not reach the relay (${e.message}). Try again in a minute.`);
  });
  later(() => { stop(); note('No answer. Check the digits, and that your phone still shows the code.'); }, 25000);
}
$('pair').textContent = isHeadset ? 'Get key from my phone' : 'Send key to headset';
$('pair').onclick = () => { if (isHeadset) { $('sendrow').hidden = false; $('codein').focus(); } else offer().catch(() => note('Could not get a code. Try again.')); };
$('send').onclick = fetchKey;
$('codein').onkeydown = e => { if (e.key === 'Enter') fetchKey(); };
