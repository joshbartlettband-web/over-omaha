import * as esbuild from 'esbuild'; import fs from 'fs';
const r=await esbuild.build({entryPoints:['src/main.js'],bundle:true,format:'esm',minify:true,write:false,target:'es2022',loader:{'.wasm':'binary'},
 plugins:[{name:'txt',setup(b){b.onResolve({filter:/\.js\.txt$/},a=>({path:process.cwd()+'/node_modules/'+a.path.slice(0,-4),namespace:'txt'}));b.onLoad({filter:/.*/,namespace:'txt'},a=>({contents:fs.readFileSync(a.path,'utf8'),loader:'text'}))}}],logLevel:'info'});
const js=r.outputFiles[0].text.replace(/<\/script/g,'<\\/script').replace(/<!--/g,'<\\!--');
fs.writeFileSync('index.html',fs.readFileSync('src/index.html','utf8').replace('/*APP*/',()=>js));
console.log(fs.statSync('index.html').size);
