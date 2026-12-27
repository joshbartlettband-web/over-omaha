import {Document,NodeIO} from '@gltf-transform/core';import {KHRDracoMeshCompression,KHRMaterialsUnlit} from '@gltf-transform/extensions';import draco3d from 'draco3d';import * as THREE from 'three';import fs from 'fs';
const pos=[],col=[],idx=[];function box(x,z,w,h,d,c){const g=new THREE.BoxGeometry(w,h,d).translate(x,h/2,z),o=pos.length/3;pos.push(...g.attributes.position.array);const n=g.attributes.normal.array;for(let i=0;i<24;i++){const k=.6+.4*Math.abs(n[i*3+1])+.2*Math.abs(n[i*3]);col.push(c[0]*k,c[1]*k,c[2]*k)}idx.push(...[...g.index.array].map(i=>i+o))}
let r=1;const R=()=>(r=(r*16807)%2147483647)/2147483647;
// ground 20 m above the local zero
for(let i=-60;i<60;i++)for(let j=-60;j<60;j++){const v=.35+.1*((i+j)&1);box(i*400+200,j*400+200,400,20,400,[v*.7,v,v*.6])}
box(-281,-300,45,213,45,[.8,.75,.6]); // First National: east -281, north 300
for(let i=0;i<900;i++){const x=(R()-.5)*9000,z=(R()-.5)*9000;if(Math.hypot(x+281,z+300)>120)box(x,z,30+R()*40,20+12+R()*40,30+R()*40,[.6,.5+R()*.2,.45])}
const doc=new Document();const b=doc.createBuffer();doc.createExtension(KHRDracoMeshCompression).setRequired(true).setEncoderOptions({quantizationBits:{POSITION:16,COLOR:8}});const un=doc.createExtension(KHRMaterialsUnlit);
const m=doc.createMaterial().setExtension('KHR_materials_unlit',un.createUnlit());
const p=doc.createPrimitive().setMaterial(m).setAttribute('POSITION',doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(b)).setAttribute('COLOR_0',doc.createAccessor().setType('VEC3').setArray(new Float32Array(col)).setBuffer(b)).setIndices(doc.createAccessor().setArray(new Uint32Array(idx)).setBuffer(b));
doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(p)));doc.getRoot().getAsset().copyright='Test Data LLC';
const io=new NodeIO().registerExtensions([KHRDracoMeshCompression,KHRMaterialsUnlit]).registerDependencies({'draco3d.encoder':await draco3d.createEncoderModule(),'draco3d.decoder':await draco3d.createDecoderModule()});
fs.writeFileSync('test/a.glb',await io.writeBinary(doc));
const la=41.2565*Math.PI/180,lo=-95.9345*Math.PI/180,h=285,a=6378137,e2=.00669437999014,N=a/Math.sqrt(1-e2*Math.sin(la)**2);const [sl,cl,so,co]=[Math.sin(la),Math.cos(la),Math.sin(lo),Math.cos(lo)];
const T=[-so,co,0,0,-sl*co,-sl*so,cl,0,cl*co,cl*so,sl,0,(N+h)*cl*co,(N+h)*cl*so,(N*(1-e2)+h)*sl,1];const bv={box:[0,0,100,25000,0,0,0,25000,0,0,0,300]};
fs.writeFileSync('test/root.json',JSON.stringify({asset:{version:'1.0'},geometricError:1e5,root:{transform:T,boundingVolume:bv,geometricError:1e5,refine:'REPLACE',children:[{boundingVolume:bv,geometricError:0,content:{uri:'/v1/3dtiles/a.glb?session=abc'}}]}}));
