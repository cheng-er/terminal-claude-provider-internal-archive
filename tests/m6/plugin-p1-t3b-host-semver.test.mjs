import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

// Host results below come from the installed, locked Paseo 0.16.2 (app.asar):
//   node_modules/@getpaseo/server/dist/server/server/plugins/index.js:195 and :620
//     assertPluginCompatibility({ ...manifest, version: this.daemonVersion, runtime: "daemon" })
//   node_modules/@getpaseo/protocol/dist/plugin-requirements.js:10-24
//     parse(version) from semver 7.8.5 (null => "version is unknown");
//     accept when satisfies(version, range) || satisfies(`${major}.${minor}.${patch}`, range)
//   node_modules/semver/classes/semver.js:40-76 (length <= 256, trim, FULL regex, safe-integer core)
// Set T3B_HOST_REQUIREMENTS to an extracted copy of plugin-requirements.js to also run the host live.
// accept = host loads the plugin; unknown = host cannot parse the version; range = parsed but outside the range.
// Rows marked contract keep the shared contract table's stricter rule (tests/m6/plugin-p1-contracts.test.mjs:19-20).
const range='>=0.16.2';
const long=length=>'0.16.2+'+'a'.repeat(length-7);
const cases=[
  ['0.16.2','accept','AVAILABLE'],
  ['0.16.2+local.1','accept','AVAILABLE'],
  ['0.16.3+build.5.x-y','accept','AVAILABLE'],
  ['0.17.0+local','accept','AVAILABLE'],
  ['0.16.1+local','range','INCOMPATIBLE'],
  ['0.16.2+','unknown','INVALID_VERSION'],
  ['0.16.2+a..b','unknown','INVALID_VERSION'],
  ['0.16.2+loc_al','unknown','INVALID_VERSION'],
  ['0.16.9007199254740992','unknown','INVALID_VERSION'],
  ['0.16.9007199254740991','accept','AVAILABLE'],
  ['0.9007199254740992.0','unknown','INVALID_VERSION'],
  ['9007199254740992.0.0','unknown','INVALID_VERSION'],
  ['0.16.99999999999999999999','unknown','INVALID_VERSION'],
  ['00.16.2','unknown','INVALID_VERSION'],
  ['0.016.2','unknown','INVALID_VERSION'],
  ['0.16.02','unknown','INVALID_VERSION'],
  ['0.16.2-01','unknown','INVALID_VERSION'],
  ['0.16.2-','unknown','INVALID_VERSION'],
  ['0.16.2-a..b','unknown','INVALID_VERSION'],
  ['0.16.2-rc_1','unknown','INVALID_VERSION'],
  ['0.17.0-rc.1','accept','INCOMPATIBLE','contract'],
  ['0.16.1-rc.1','range','INCOMPATIBLE'],
  ['0.16.3-rc.1','accept','INCOMPATIBLE','contract'],
  ['0.16.2-0','accept','INCOMPATIBLE','contract'],
  ['0.16.3-rc.1+b.2','accept','INCOMPATIBLE','contract'],
  [' 0.16.2','accept','INVALID_VERSION','contract'],
  ['0.16.2 ','accept','INVALID_VERSION','contract'],
  ['0.16.2\n','accept','INVALID_VERSION','contract'],
  ['v0.16.2','accept','INVALID_VERSION','contract'],
  [' v0.16.2','accept','INVALID_VERSION','contract'],
  ['V0.16.2','unknown','INVALID_VERSION'],
  ['=0.16.2','unknown','INVALID_VERSION'],
  ['0.16','unknown','INVALID_VERSION'],
  ['0.16.2.1','unknown','INVALID_VERSION'],
  ['','unknown','INVALID_VERSION'],
  [long(256),'accept','AVAILABLE'],
  [long(257),'unknown','INVALID_VERSION'],
];
const mapped={accept:'AVAILABLE',range:'INCOMPATIBLE',unknown:'INVALID_VERSION'};
const gateFile=path.resolve(import.meta.dirname,'../../stage/terminal-chat/runtime/host-version-gate.ts');
const id='srv_T3bHostSemver';
const client=version=>({getLastServerInfoMessage:()=>({version,serverId:id,permissions:['daemon.read'],protocolVersion:1}),
  getDaemonStatus:async()=>({version:'0.16.2',serverId:id})});

async function hostResults(){
  if(!process.env.T3B_HOST_REQUIREMENTS)return null;
  const {assertPluginCompatibility}=await import(pathToFileURL(process.env.T3B_HOST_REQUIREMENTS).href);
  return cases.map(([version])=>{
    try{assertPluginCompatibility({id:'terminal-claude-provider',requirements:{paseo:range},version,runtime:'daemon'});return 'accept';}
    catch(error){return /version is unknown/.test(error.message)?'unknown':/requires Paseo/.test(error.message)?'range':'other';}
  });
}

test('T3b-1 返工1 宿主对照表：非合同行的门判定与宿主结果一一对应（设 T3B_HOST_REQUIREMENTS 时另对安装包实测）',async()=>{
  const live=await hostResults();
  if(live)console.log('host-live',JSON.stringify(cases.map(([version],i)=>[version.length>40?'len'+version.length:version,live[i]])));
  for(const [index,[version,host,gate,note]] of cases.entries()){
    if(live)assert.equal(live[index],host,'宿主实测：'+JSON.stringify(version));
    if(note==='contract')assert.notEqual(mapped[host],gate,'合同行必须是有意的差异：'+JSON.stringify(version));
    else assert.equal(mapped[host],gate,JSON.stringify(version));
  }
});

test('T3b-1 返工1 产品门按宿主语义解析版本（build、预发行、安全整数、前导零、空白、v 前缀、长度）',async()=>{
  const {qualifyHost}=await import(pathToFileURL(gateFile).href);
  const manifest=await import(pathToFileURL(path.resolve(import.meta.dirname,'../../stage/terminal-chat/paseo-plugin.json')).href,{with:{type:'json'}});
  assert.equal(manifest.default.requirements.paseo,range);
  for(const [version,,gate] of cases)assert.equal(await qualifyHost(client(version)),gate,JSON.stringify(version));
});
