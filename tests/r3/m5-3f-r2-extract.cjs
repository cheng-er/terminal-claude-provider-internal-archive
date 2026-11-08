const fs=require('fs'),path=require('path'),crypto=require('crypto');
if(!process.versions.electron||process.env.ELECTRON_RUN_AS_NODE!=='1')throw Error('Use installed Electron, read-only ASAR');
const asar='C:/Program Files/Paseo/resources/app.asar',out=path.resolve(__dirname,'../../probe/source-0.15.1');
const version=JSON.parse(fs.readFileSync(asar+'/package.json','utf8')).version;if(version!=='0.15.1')throw Error('Unexpected installed Paseo '+version);
const rows=[];function copy(file){const name=path.relative(asar,file).replaceAll('\\','/'),data=fs.readFileSync(file),target=path.join(out,name);fs.mkdirSync(path.dirname(target),{recursive:true});if(fs.existsSync(target)&&!fs.readFileSync(target).equals(data))throw Error('Existing extraction differs: '+name);fs.writeFileSync(target,data);rows.push({path:name,sha256:crypto.createHash('sha256').update(data).digest('hex')});}
function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,e.name);if(e.isDirectory()){if(e.name!=='node_modules')walk(f);}else if(/\.(js|json|ts)$/.test(e.name))copy(f);}}
copy(asar+'/package.json');for(const name of ['@getpaseo/server','@getpaseo/client','@agentclientprotocol/sdk','node-pty','@xterm/headless']){const d=asar+'/node_modules/'+name;if(fs.existsSync(d))walk(d);}
fs.writeFileSync(path.resolve(__dirname,'../../logs/m5-3f-r2-source-0.15.1-sha256.json'),JSON.stringify({version,source:asar,output:out,files:rows.length,filesList:rows},null,2));console.log(JSON.stringify({version,files:rows.length,out}));
