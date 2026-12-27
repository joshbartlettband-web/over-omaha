# Over Omaha

Fly over the Omaha metro as a bird, in a Quest headset or on any screen.

Play: https://joshbartlettband-web.github.io/over-omaha/

You need a map key: a free Cesium ion access token (https://ion.cesium.com) or a Google Map Tiles API key. Paste it on the start page. It is saved in your browser. To move it to a headset, tap **Send key to headset** on the phone, then press **Get key from my phone** in the headset and type the code. Never commit a key to this repository.

## Changing it

`index.html` is built from `src/`. Run `npm install`, edit `src/main.js`, then `npm run build`. Places to visit are listed at the top of `src/main.js`.

`npm test` flies a stand-in city on a simulated phone and Quest 2. It needs Chrome at `/usr/bin/google-chrome`.

City imagery comes from Google Photorealistic 3D Tiles, drawn with three.js and 3d-tiles-renderer.

Time of day, picture settings and haze distance are the `TIMES` and `PICTURE` tables near the top of `src/main.js`.
