import P from 'puppeteer-core';import fs from 'fs';
const iwer=fs.readFileSync('node_modules/iwer/build/iwer.min.js','utf8');
const br=await P.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'],headless:'new'});
async function open(vp,xr){const p=await br.newPage();await p.setViewport(vp);p.on('console',m=>console.log('  [c]',m.text().slice(0,250)));p.on('pageerror',e=>console.log('  [ERR]',e.message));
 await p.setRequestInterception(true);p.on('request',q=>{const u=q.url(),H={'access-control-allow-origin':'*','access-control-allow-headers':'*'};
 if(u.startsWith('blob:')||u.startsWith('data:'))return q.continue();
 if(u==='https://sim.test/')return q.respond({contentType:'text/html',body:fs.readFileSync('index.html')});
 if(u.startsWith('https://sim.test/')){const f=(u.includes('/basis/')?'.':(process.env.CITY||'/tmp/none'))+decodeURI(new URL(u).pathname).replace(u.includes('/city/')?'/city':'','');return fs.existsSync(f)?q.respond({body:fs.readFileSync(f)}):q.respond({status:404,body:''})}
 if(u.includes('api.cesium.com')){if(u.includes('bad'))return q.respond({status:401,headers:H,body:'{}'});return q.respond({headers:H,contentType:'application/json',body:JSON.stringify({type:'3DTILES',externalType:'3DTILES',options:{url:'https://tile.googleapis.com/v1/3dtiles/root.json?key=K'}})})}
 if(u.includes('root.json'))return q.respond({headers:H,contentType:'application/json',body:fs.readFileSync(process.env.ROOT||'test/root.json')});
 if(u.includes('a.glb'))return q.respond({headers:H,contentType:'model/gltf-binary',body:fs.readFileSync('test/a.glb')});q.abort()});
 if(xr)await p.evaluateOnNewDocument(iwer+`;window.xrd=new IWER.XRDevice(IWER.metaQuest2);xrd.installRuntime({forceInstall:true});xrd.stereoEnabled=true;`);
 await p.goto('https://sim.test/');await p.select('#city',process.env.VIEW||'google');return p}
const st=p=>p.evaluate(()=>{const o=overOmaha,s=o.S;return {pos:o.rig.position.toArray().map(Math.round),ground:+s.ground.toFixed(1),speed:+s.speed.toFixed(1),hd:+s.heading.toFixed(0),hold:s.hold,fade:+s.fade.toFixed(2),vis:o.tiles?.visibleTiles.size,err:o.tiles?.errorTarget,calls:o.renderer.info.render.calls,cred:document.getElementById('cred').innerText}});
const ready=p=>p.waitForFunction(()=>overOmaha.S.flying&&!overOmaha.S.hold&&!overOmaha.S.pending&&overOmaha.S.fade<.05&&!overOmaha.line.length,{timeout:90000,polling:300});
const w=ms=>new Promise(r=>setTimeout(r,ms));
const mode=process.argv[2];
if(mode==='flat'){const p=await open({width:390,height:800,isMobile:true,hasTouch:true,deviceScaleFactor:1});await w(1500);await p.screenshot({path:'test/s1.png'});
 await p.click('#flat');console.log('nokey:',await p.$eval('#msg',e=>e.textContent));await p.type('#key','bad');await p.click('#flat');await w(3000);console.log('bad:',await p.$eval('#msg',e=>e.textContent));
 await p.$eval('#key',e=>e.value='eyJgood');await p.click('#flat');await ready(p);await p.screenshot({path:'test/s2.png'});console.log(await st(p));
 // fly straight at the tower
 await p.evaluate(()=>{const o=overOmaha;o.rig.position.set(281-400,80,300);o.S.heading=270;});let min=1e9;for(let i=0;i<40;i++){await w(400);const d=await p.evaluate(()=>{const r=overOmaha.rig.position;return [Math.hypot(r.x-281,r.z-300),r.y]});if(d[0]<min){min=d[0];var at=d}}console.log('tower closest',at,await st(p));
 await p.evaluate(()=>{const o=overOmaha;o.rig.position.set(281-1200,140,300);o.S.heading=280;o.S.speed=20});await w(2500);await p.screenshot({path:'test/s3.png'});
 await p.click('#quit');await w(500);console.log('landed',await p.$eval('#start',e=>!e.hidden));}
else{const p=await open({width:1280,height:720},true);await w(1000);await p.$eval('#key',e=>e.value='eyJgood');console.log('vr btn hidden',await p.$eval('#vr',e=>e.hidden));await p.click('#vr');await ready(p);await p.evaluate(()=>{overOmaha.S.fps=true});await w(600);await p.screenshot({path:'test/v1.png'});console.log(await st(p));
 const h0=await st(p);await p.evaluate(()=>xrd.controllers.right.updateAxes('thumbstick',1,0));await w(4000);console.log('turn right: hd',h0.hd,'->',(await st(p)).hd);await p.screenshot({path:'test/v2.png'});
 await p.evaluate(()=>{xrd.controllers.right.updateAxes('thumbstick',0,-1);xrd.controllers.left.updateAxes('thumbstick',0,-1)});const a=await st(p);await w(4000);const b=await st(p);console.log('climb',a.pos,b.pos,b.speed);
 await p.evaluate(()=>{xrd.controllers.right.updateAxes('thumbstick',0,0);xrd.controllers.left.updateAxes('thumbstick',0,0);xrd.controllers.right.updateButtonValue('a-button',1)});await w(1500);await p.evaluate(()=>xrd.controllers.right.updateButtonValue('a-button',0));await w(800);await ready(p);console.log('place',await p.evaluate(()=>overOmaha.PLACES[overOmaha.S.place][0]),await st(p));await p.screenshot({path:'test/v3.png'});
 await p.evaluate(()=>overOmaha.renderer.xr.getSession().end());await w(800);console.log('back on start',await p.$eval('#start',e=>!e.hidden));}
await br.close();
