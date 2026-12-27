# Over Omaha

Fly over the Omaha metro as a bird, in a Quest headset or on any screen.

Play: https://joshbartlettband-web.github.io/over-omaha/

You need a map key: a free Cesium ion access token (https://ion.cesium.com) or a Google Map Tiles API key. Paste it on the start page. It is saved in your browser. To move it to a headset, tap **Send key to headset** on the phone, then press **Get key from my phone** in the headset and type the code. Never commit a key to this repository.

## Changing it

`index.html` is built from `src/`. Run `npm install`, edit `src/main.js`, then `npm run build`. Places to visit are listed at the top of `src/main.js`.

`npm test` flies a stand-in city on a simulated phone and Quest 2. It needs Chrome at `/usr/bin/google-chrome`.

## The city model

`city/build.py` on the `city-data` branch builds downtown from public data: USDA NAIP aerial photos and USGS 3DEP lidar (public domain) and OpenStreetMap (ODbL). GitHub runs it when that branch changes and saves the result to the `city-build` branch. Publishing the site picks it up. To publish a new model, re-run "Publish site".

The Google map is only ever streamed live. None of it is stored or used to make the model.

The live city imagery comes from Google Photorealistic 3D Tiles, drawn with three.js and 3d-tiles-renderer.

Time of day, picture settings and haze distance are the `TIMES` and `PICTURE` tables near the top of `src/main.js`.
