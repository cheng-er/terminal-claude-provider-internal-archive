// Derive all raw sources from vendor-sync's actual package/file manifests.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const [expected,vendor,out]=process.argv.slice(2),asar=process.env.M5_TEST_INSTALLATION_ASAR??'C:/Program Files/Paseo/resources/app.asar';
if(process.env.M5_TEST_INSTALLATION_ASAR){const run=process.env.M5_RUN_ROOT,rel=run&&path.relative(path.resolve(run),path.resolve(asar));if(!run||!path.isAbsolute(asar)||!rel||rel.startsWith('..')||path.isAbsolute(rel))throw Error('Installation fixture must belong to explicit run-root');}
if(!process.versions.electron||process.env.ELECTRON_RUN_AS_NODE!=='1')throw Error('Use installed Electron');
const version=JSON.parse(fs.readFileSync(asar+'/package.json')).version;if(version!==expected)throw Error('Installed version mismatch: '+version);
if(!vendor){console.log(JSON.stringify({version}));process.exit(0);}
if(!path.isAbsolute(vendor)||!path.isAbsolute(out)||fs.existsSync(out))throw Error('New absolute extraction directory required');
const m=JSON.parse(fs.readFileSync(path.join(vendor,'VERSION.json'))),rows=[],hash=b=>crypto.createHash('sha256').update(b).digest('hex');if(m.paseoVersion!==expected)throw Error('Candidate version mismatch');
function copy(source,name,expectedHash){const b=fs.readFileSync(source);if(expectedHash&&hash(b)!==expectedHash)throw Error('Installed bytes differ: '+name);const target=path.join(out,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,b);rows.push({path:name,sha256:hash(b)});}
const packages=[...m.packages].sort((a,b)=>b.name.length-a.name.length);
for(const [file,sha]of Object.entries(m.files).filter(([n])=>n.startsWith('node_modules/'))){const p=packages.find(p=>file.startsWith('node_modules/'+p.name+'/'));if(!p)throw Error('Unlisted synchronized package: '+file);const source=path.join(p.sourcePath,file.slice(('node_modules/'+p.name+'/').length));if(!path.resolve(source).startsWith(path.resolve(asar)+path.sep))throw Error('Source escapes ASAR');copy(source,file,sha);}
// Root pure-rule files originate in server agent sources, outside SDK packages.
const server=asar+'/node_modules/@getpaseo/server';
function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory()){if(e.name!=='node_modules')walk(f);}else if(/\.(js|json|ts)$/.test(e.name))copy(f,path.relative(asar,f));}}walk(server);
fs.writeFileSync(path.join(out,'extraction.json'),JSON.stringify({version,packages:m.packages.map(p=>p.name).sort(),files:rows.length,filesList:rows},null,2));console.log(JSON.stringify({version,packages:m.packages.map(p=>p.name).sort(),files:rows.length,out}));
