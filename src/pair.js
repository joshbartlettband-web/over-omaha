// Sends the map key from a phone to a headset. The headset shows a six-digit code, the phone types it,
// and the key goes straight between the two over an encrypted WebRTC channel. PeerJS only introduces them.
import { Peer } from 'peerjs';
const $ = id => document.getElementById(id);
const ua = navigator.userAgent;
export const isHeadset = /OculusBrowser|Quest/.test(ua) || new URLSearchParams(location.search).has('headset');
export const isPhone = !isHeadset && /Android|iPhone|iPad|Mobile/.test(ua);
const PREFIX = 'over-omaha-', store = k => { try { localStorage.setItem('over-omaha-key', k); } catch { /* private mode */ } };
const note = t => { $('pairmsg').textContent = t; };
let peer = null, timer = 0;
function stop() { clearTimeout(timer); peer?.destroy(); peer = null; }

function receive(tries = 0) {
  stop();
  const code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
  note('Getting a code…');
  peer = new Peer(PREFIX + code);
  timer = setTimeout(() => { stop(); $('code').textContent = ''; note('That code expired. Press the button for a new one.'); }, 6e5);
  peer.on('open', () => { $('code').textContent = code.slice(0, 3) + ' ' + code.slice(3); note('On your phone, open this same page, tap "Send key to headset" and type this code.'); });
  peer.on('connection', c => c.on('data', d => {
    const key = typeof d?.key === 'string' ? d.key.trim() : '';
    if (!/^[\w.-]{20,3000}$/.test(key)) return;
    $('key').value = key; store(key); c.send({ ok: 1 });
    $('code').textContent = ''; note('Got the key from your phone. You are ready to fly.');
    clearTimeout(timer); timer = setTimeout(stop, 1500);
  }));
  peer.on('error', e => {
    if (e.type === 'unavailable-id' && tries < 4) return receive(tries + 1);
    stop(); $('code').textContent = ''; note('Could not get a code. Check the connection and try again.');
  });
}
function send() {
  const key = $('key').value.trim(), code = $('codein').value.replace(/\D/g, '');
  if (!key) { note('Paste the map key above first.'); $('key').focus(); return; }
  if (code.length !== 6) { note('Type the six digits shown in the headset.'); $('codein').focus(); return; }
  store(key); stop(); note('Sending…');
  const fail = t => { stop(); note(t); };
  timer = setTimeout(() => fail('No answer from the headset. Check that both are online and try again.'), 25000);
  peer = new Peer();
  peer.on('open', () => {
    const c = peer.connect(PREFIX + code, { reliable: true });
    c.on('open', () => c.send({ key }));
    c.on('data', d => { if (d?.ok) fail('Sent. Put the headset on and press Fly in VR.'); });
  });
  peer.on('error', e => fail(e.type === 'peer-unavailable' ? 'No headset is showing that code. Check the digits.' : 'Could not connect. Try again.'));
}
$('pair').textContent = isHeadset ? 'Get key from my phone' : 'Send key to headset';
$('pair').onclick = () => { if (isHeadset) receive(); else { $('sendrow').hidden = false; $('codein').focus(); } };
$('send').onclick = send;
$('codein').onkeydown = e => { if (e.key === 'Enter') send(); };
