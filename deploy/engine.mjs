import fs from 'node:fs';
import childProcess from 'node:child_process';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {pathToFileURL} from 'node:url';
import {userInfo} from 'node:os';
import {sha,fail,protect,inventory,ports,withRegistryLock,processIdentity,installTransactionSignals,canonicalPath} from './platform.mjs';
import {describeProjection,rollbackProjectionIO} from './rollback-projection.mjs';
import {getReviewedVersion,listReviewedVersions,resolveReviewedHost,readInstallIdentity} from './reviewed-paseo.mjs';
import {fileLockSnapshot,mutateLock,publishExclusiveLock,releaseFileLock,sameLockFile,writeLockRecord} from '../stage/terminal-chat/registration.mjs';
import {processPresence} from '../stage/terminal-chat/process-created.mjs';
export {withRegistryLock};
export const BASE='4abf9f6f4595beaa188a7adc8162af8201e0243d';
export const CANDIDATE_FILE_COUNT=641;
const commandEvents=['SessionStart','UserPromptSubmit','SessionEnd'];
const httpEvents=['MessageDisplay','Stop','StopFailure'];
const requiredPaths=['home','source','state','registry','install','backup','evidence','privateRoot','paseoInstallRoot','oldRuntime','settings','config','legacyManifest','reviewedCli','nodePath','claudePath'];
const bytes=f=>{try{return fs.readFileSync(f);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const hash=b=>b===null?null:sha(b);
const json=b=>b===null?{}:JSON.parse(b.toString('utf8').replace(/^\uFEFF/,''));
export const encode=j=>Buffer.from(JSON.stringify(j,null,2)+'\n');
const fingerprint=j=>sha(encode(j));
const inside=(root,file)=>{const r=path.relative(path.resolve(root),path.resolve(file));return r===''||r!=='..'&&!r.startsWith('..'+path.sep)&&!path.isAbsolute(r);};
export function noLinks(file){let at=path.resolve(file);while(true){try{const stat=fs.lstatSync(at);if(stat.isSymbolicLink()||stat.isFile()&&stat.nlink!==1)fail('LINK_FORBIDDEN');}catch(e){if(e.code!=='ENOENT')throw e;}const p=path.dirname(at);if(p===at)break;at=p;}}
// The official npm package of Claude Code hard-links bin/claude.exe to its
// platform package binary. Accept exactly that pair: one extra link, located
// inside the same package, same volume and file id, neither path symlinked.
// Any other hard link on claudePath still fails closed with LINK_FORBIDDEN.
export const CLAUDE_NPM_PEER=['node_modules','@anthropic-ai','claude-code-win32-x64','claude.exe'];
export function claudeLinkCheck(file){
  const at=path.resolve(file);let stat;try{stat=fs.lstatSync(at,{bigint:true});}catch(e){if(e.code==='ENOENT'){noLinks(at);return;}throw e;}
  if(stat.isSymbolicLink()||!stat.isFile()||stat.nlink===1n){noLinks(at);return;}
  const pkg=path.dirname(path.dirname(at)),peer=path.join(pkg,...CLAUDE_NPM_PEER);
  if(stat.nlink!==2n||path.basename(path.dirname(at)).toLowerCase()!=='bin'||path.basename(at).toLowerCase()!=='claude.exe')fail('LINK_FORBIDDEN');
  noLinks(path.dirname(at));noLinks(path.dirname(peer));
  let other;try{other=fs.lstatSync(peer,{bigint:true});}catch(e){if(e.code==='ENOENT')fail('LINK_FORBIDDEN');throw e;}
  if(other.isSymbolicLink()||!other.isFile()||other.nlink!==2n||other.ino===0n||other.ino!==stat.ino||other.dev!==stat.dev)fail('LINK_FORBIDDEN');
}
const RACY_WINDOW_NS=100_000_000n;
const fileDigestCache=new Map();
const bridgeNodeCache=new Map();
const reviewedCliCache=new Map();
const nowNs=()=>BigInt(Date.now())*1_000_000n;
const sameFileStat=(cached,stat)=>Boolean(cached)&&stat.ino!==0n&&cached.dev===stat.dev&&cached.ino===stat.ino&&cached.size===stat.size&&cached.mtimeNs===stat.mtimeNs&&cached.ctimeNs===stat.ctimeNs&&cached.nlink===stat.nlink&&cached.cachedAtNs-(stat.mtimeNs>stat.ctimeNs?stat.mtimeNs:stat.ctimeNs)>=RACY_WINDOW_NS;
const sameExactStat=(a,b)=>Boolean(a&&b)&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.nlink===b.nlink;
function singleLinkStat(file){
  try{const stat=fs.lstatSync(file,{bigint:true});if(stat.isSymbolicLink()||stat.isFile()&&stat.nlink!==1n)fail('LINK_FORBIDDEN');return stat;}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function fileDigests(file,needBlob=false,existingStat){
  const key=canonicalPath(file);
  for(let attempt=0;attempt<3;attempt++){
    const stat=(attempt===0&&existingStat!==undefined)?existingStat:(noLinks(file),singleLinkStat(file));
    if(!stat){
      fileDigestCache.delete(key);
      if(attempt>0)fail('FILE_CHANGED_DURING_READ');
      return null;
    }
    if(!stat.isFile()){fileDigestCache.delete(key);fail('NON_REGULAR_FILE');}
    if(attempt===0){
      const cached=fileDigestCache.get(key);
      if(sameFileStat(cached,stat)&&(!needBlob||cached.blob!==undefined))return cached;
    }
    let fd,opened,data,afterFd,afterVisible;
    try{
      fd=fs.openSync(file,'r');
      opened=fs.fstatSync(fd,{bigint:true});
      if(!opened.isFile()){fileDigestCache.delete(key);fail('NON_REGULAR_FILE');}
      if(opened.nlink!==1n){fileDigestCache.delete(key);fail('LINK_FORBIDDEN');}
      if(!sameExactStat(stat,opened)){
        fileDigestCache.delete(key);
        if(opened.dev!==stat.dev||opened.ino!==stat.ino)singleLinkStat(file);
        continue;
      }
      data=fs.readFileSync(fd);
      afterFd=fs.fstatSync(fd,{bigint:true});
      afterVisible=singleLinkStat(file);
    }finally{if(fd!==undefined)fs.closeSync(fd);}
    if(afterFd.nlink!==1n){fileDigestCache.delete(key);fail('LINK_FORBIDDEN');}
    if(!afterFd.isFile()){fileDigestCache.delete(key);fail('NON_REGULAR_FILE');}
    if(!afterVisible){fileDigestCache.delete(key);continue;}
    if(!afterVisible.isFile()){fileDigestCache.delete(key);fail('NON_REGULAR_FILE');}
    if(sameExactStat(opened,afterFd)&&sameExactStat(opened,afterVisible)){
      const entry={dev:afterFd.dev,ino:afterFd.ino,size:afterFd.size,mtimeNs:afterFd.mtimeNs,ctimeNs:afterFd.ctimeNs,nlink:afterFd.nlink,cachedAtNs:nowNs(),sha256:sha(data),blob:needBlob?createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex'):undefined};
      if(fileDigestCache.size>8192)fileDigestCache.clear();
      fileDigestCache.set(key,entry);
      return entry;
    }
    fileDigestCache.delete(key);
  }
  fileDigestCache.delete(key);
  fail('FILE_CHANGED_DURING_READ');
}
export function visitTree(root,visit,{checkEntry=noLinks,retiredDirectory=()=>false}={}){
  noLinks(root);
  const fastLink=checkEntry===noLinks;
  function walk(dir){
    let entries;
    try{entries=fs.readdirSync(dir,{withFileTypes:true});}
    catch(error){
      if(error.code==='ENOENT'&&dir!==root&&retiredDirectory(dir)&&
         !fs.lstatSync(dir,{throwIfNoEntry:false}))return;
      throw error;
    }
    for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))){
      const file=path.join(dir,entry.name);
      const stat=fastLink?singleLinkStat(file):(checkEntry(file,entry),undefined);
      if(entry.isDirectory())walk(file);
      else if(entry.isFile())visit(file,path.relative(root,file).split(path.sep).join('/'),stat);
      else fail('NON_REGULAR_FILE');
    }
  }
  walk(root);
}
export function tree(root){
  const result={};
  visitTree(root,(file,name,stat)=>{result[name]=fileDigests(file,false,stat).sha256;});
  return result;
}
function registryTree(s){const t=tree(s.registry);delete t['coordinator.lock'];delete t['stop-request.json'];return t;}
function disjoint(a,b){if(inside(a,b)||inside(b,a))fail('PATH_OVERLAP');}
export function validate(s,o={}){
  for(const k of requiredPaths){if(typeof s[k]!=='string'||!path.isAbsolute(s[k]))fail('EXPLICIT_PATH_REQUIRED_'+k);if(k==='claudePath')claudeLinkCheck(s[k]);else noLinks(s[k]);}
  const targets=['install','backup','evidence','privateRoot'];
  for(let i=0;i<targets.length;i++)for(let j=i+1;j<targets.length;j++)disjoint(s[targets[i]],s[targets[j]]);
  for(const k of targets){disjoint(s[k],s.registry);disjoint(s[k],s.state);disjoint(s[k],s.source);}
  disjoint(s.source,s.registry);disjoint(s.install,s.paseoInstallRoot);
  const files=[s.oldRuntime,s.settings,s.config,s.legacyManifest,path.join(s.registry,'terminal-chat-runtime.json')];
  if(new Set(files.map(f=>path.resolve(f).toLowerCase())).size!==files.length)fail('TARGET_COLLISION');
  if(!inside(s.state,s.oldRuntime)||!inside(s.state,s.legacyManifest)||inside(s.registry,s.oldRuntime))fail('RUNTIME_LAYOUT');
  if(!/^\d+\.\d+\.\d+$/.test(s.claudeMinVersion??''))fail('CLAUDE_MIN_VERSION_REQUIRED');
  if(s.globalHooks!==undefined&&!['remove','keep'].includes(s.globalHooks))fail('GLOBAL_HOOK_OPTION_INVALID');
  stopBudgetMs(s);if(s.excludePids!==undefined&&(!Array.isArray(s.excludePids)||s.excludePids.some(p=>!Number.isSafeInteger(p)||p<=0)))fail('EXCLUDED_PIDS_INVALID');
  if(s.rehearsalFakeClaude){
    if(!o.rehearsal)fail('FAKE_CLAUDE_REQUIRES_REHEARSAL');
    const f=s.rehearsalFakeClaude;
    for(const value of [s.claudePath,f.script,f.state])if(typeof value!=='string'||!path.isAbsolute(value)||!s.rehearsalRoot||!inside(s.rehearsalRoot,value))fail('FAKE_CLAUDE_OUTSIDE_ROOT');
    noLinks(f.script);noLinks(f.state);
    if(hash(bytes(s.claudePath))!==f.sha256||hash(bytes(f.script))!==f.scriptSha256)fail('FAKE_CLAUDE_CHANGED');
  }
  if(o.rehearsal){
    if(!s.rehearsalRoot||!path.isAbsolute(s.rehearsalRoot))fail('REHEARSAL_ROOT_REQUIRED');
    noLinks(s.rehearsalRoot);
    // USERPROFILE is deliberately redirected in the approved rehearsal shell.
    // Query the account profile from the OS instead of trusting that override.
    const real=userInfo().homedir;
    const forbidden=['D:/CCSwitch/RemoteAgent/terminal-chat','D:/CCSwitch/RemoteAgent/terminal-chat-state','D:/CCSwitch/RemoteAgent/terminal-chat-private',...(real?[path.join(real,'.paseo'),path.join(real,'.claude')]:[])];
    for(const k of ['home','state','registry','install','backup','evidence','privateRoot','oldRuntime','settings','config','legacyManifest']){
      if(!inside(s.rehearsalRoot,s[k])||real&&path.resolve(s[k]).toLowerCase()===path.resolve(real).toLowerCase()||forbidden.some(r=>inside(r,s[k])||inside(s[k],r)))fail('REHEARSAL_REAL_PATH_REJECTED');
    }
  }
  if(process.env.PASEO_TERMINAL_ID||process.env.TERMINAL_CHAT_MANAGED_SESSION)fail('EXTERNAL_POWERSHELL_REQUIRED');
  return s;
}
function atomic(file,data,expected){
  noLinks(file);
  const initialStat=singleLinkStat(file);
  let current=null,want=expected;
  if(expected===null){
    if(initialStat!==null)fail('STALE_WRITE');
  }else{
    current=initialStat===null?null:bytes(file);
    const currentHash=hash(current);
    want=expected===undefined?currentHash:expected;
    if(currentHash!==want)fail('STALE_WRITE');
  }
  if(data===null){if(current!==null)fs.unlinkSync(file);}else{
    const dir=path.dirname(file),tmp=file+'.d1-'+randomUUID();
    let renamed=false;
    try{
      try{fs.writeFileSync(tmp,data,{flag:'wx'});}
      catch(error){if(error.code!=='ENOENT')throw error;fs.mkdirSync(dir,{recursive:true});noLinks(dir);fs.writeFileSync(tmp,data,{flag:'wx'});}
      noLinks(file);
      if(want===null?singleLinkStat(file)!==null:hash(bytes(file))!==want)fail('STALE_WRITE');
      fs.renameSync(tmp,file);
      renamed=true;
    }finally{if(!renamed&&fs.existsSync(tmp))fs.unlinkSync(tmp);}
  }
  noLinks(file);
  if(data===null){
    if(singleLinkStat(file)!==null)fail('READBACK_FAILED');
  }else{
    const back=bytes(file);
    if(!back||!back.equals(data))fail('READBACK_FAILED');
  }
}
function record(s,name,value){fs.mkdirSync(s.evidence,{recursive:true});atomic(path.join(s.evidence,name+'.json'),encode(value));return value;}
function readRecord(s,name){const b=bytes(path.join(s.evidence,name+'.json'));if(!b)fail('MISSING_'+name.toUpperCase());return json(b);}
function store(s,b,preHash){
  if(b===null)return null;
  const h=preHash??hash(b),dir=path.join(s.backup,'objects'),file=path.join(dir,h+'.bin');
  noLinks(file);
  const stat=singleLinkStat(file);
  if(!stat)atomic(file,b,null);
  else if(fileDigests(file,false,stat).sha256!==h)fail('BACKUP_CORRUPT');
  return h;
}
function load(s,h){if(h===null)return null;const file=path.join(s.backup,'objects',h+'.bin');noLinks(file);const b=bytes(file);if(hash(b)!==h)fail('BACKUP_CORRUPT');return b;}
function verifyBackupObject(s,h){
  if(h===null)return;
  const file=path.join(s.backup,'objects',h+'.bin');
  noLinks(file);
  const stat=singleLinkStat(file);
  if(!stat||!stat.isFile()||fileDigests(file,false,stat).sha256!==h)fail('BACKUP_CORRUPT');
}
export function checkLegacyCandidate(s,o={}){
  if(!o.rehearsal&&!fs.statSync(path.join(s.source,'provider/index.server.ts'),{throwIfNoEntry:false})?.isFile())fail('LEGACY_APPLY_PLUGIN_CANDIDATE');
}
export function checkBridgeNode(s){
  noLinks(s.nodePath);
  const stat=singleLinkStat(s.nodePath);
  if(!stat)return false;
  if(!stat.isFile())fail('NON_REGULAR_FILE');
  const real=canonicalPath(fs.realpathSync.native(s.nodePath));
  const key=canonicalPath(s.nodePath)+'|'+real;
  const cached=bridgeNodeCache.get(key);
  if(sameFileStat(cached,stat))return true;
  const result=childProcess.spawnSync(s.nodePath,['--version'],{encoding:'utf8',windowsHide:true,timeout:10000});
  const version=/^v(\d+)\.(\d+)\.\d+$/.exec(result.stdout?.trim());
  const ok=Boolean(result.status===0&&version&&((Number(version[1])===22&&Number(version[2])>=18)||(Number(version[1])===23&&Number(version[2])>=6)||Number(version[1])>=24));
  noLinks(s.nodePath);
  const after=singleLinkStat(s.nodePath);
  if(!after||!after.isFile()||!sameExactStat(stat,after))fail('BRIDGE_NODE_CHANGED');
  const afterReal=canonicalPath(fs.realpathSync.native(s.nodePath));
  if(afterReal!==real)fail('BRIDGE_NODE_CHANGED');
  if(ok){
    if(bridgeNodeCache.size>64)bridgeNodeCache.clear();
    bridgeNodeCache.set(key,{dev:after.dev,ino:after.ino,size:after.size,mtimeNs:after.mtimeNs,ctimeNs:after.ctimeNs,nlink:after.nlink,cachedAtNs:nowNs()});
  }
  return ok;
}
const hostParams=(s,o={})=>({paseoInstallRoot:s.paseoInstallRoot,rehearsalRoot:o.rehearsal?s.rehearsalRoot:undefined});
const hostOptions=(o={})=>({...(o.registryDir?{registryDir:o.registryDir}:{}),...(o.readIdentity?{readIdentity:o.readIdentity}:{})});
export function sourceCheck(s,o={}){
  const manifest=json(bytes(path.join(import.meta.dirname,'candidate-manifest.json'))),expected=manifest.files;
  if(manifest.base!==BASE||!expected||typeof expected!=='object'||Array.isArray(expected)||Object.keys(expected).length!==CANDIDATE_FILE_COUNT)fail('CANDIDATE_MANIFEST');
  const actual={},blobs={};
  visitTree(s.source,(file,name,stat)=>{
    const d=fileDigests(file,true,stat);
    actual[name]=d.sha256;
    blobs[name]=d.blob;
  });
  if(!equal(Object.keys(actual).sort(),Object.keys(expected).sort()))fail('CANDIDATE_FILES');
  for(const [name,blob]of Object.entries(expected)){if(blobs[name]!==blob)fail('CANDIDATE_HASH');}
  const opts=hostOptions(o);
  const v=json(bytes(path.join(s.source,'vendor/VERSION.json')));
  const vendorVersion=typeof v.paseoVersion==='string'&&v.paseoVersion?v.paseoVersion:v.version;
  if(typeof vendorVersion!=='string'||!vendorVersion)fail('VENDOR_VERSION');
  const vendorEntry=getReviewedVersion(vendorVersion,opts);
  if(!vendorEntry)fail('VENDOR_VERSION');
  if(v.pureRules?.sourceAgentSha256!==vendorEntry.vendorSource.sourceAgentSha256||v.pureRules?.modelManifestSha256!==vendorEntry.vendorSource.modelManifestSha256)fail('VENDOR_SOURCE_MISMATCH');
  return actual;
}
export function reviewedCliFor(s,o={}){
  return resolveReviewedHost(hostParams(s,o),hostOptions(o)).entry.cli;
}
export function assertReviewedCli(cli,s,o={}){
  if(!equal(cli,reviewedCliFor(s,o)))fail('CLI_PIN_REVIEW_CHANGED');
}
function readReviewedCliCached(file){
  const key=canonicalPath(file);
  for(let attempt=0;attempt<3;attempt++){
    noLinks(file);
    const stat=singleLinkStat(file);
    if(!stat){
      reviewedCliCache.delete(key);
      if(attempt>0)fail('FILE_CHANGED_DURING_READ');
      return {cli:{},fp:null};
    }
    if(!stat.isFile()){reviewedCliCache.delete(key);fail('NON_REGULAR_FILE');}
    if(attempt===0){
      const cached=reviewedCliCache.get(key);
      if(sameFileStat(cached,stat))return {cli:cached.cli,fp:cached.fp};
    }
    let fd,opened,data,afterFd,afterVisible;
    try{
      fd=fs.openSync(file,'r');
      opened=fs.fstatSync(fd,{bigint:true});
      if(!opened.isFile()){reviewedCliCache.delete(key);fail('NON_REGULAR_FILE');}
      if(opened.nlink!==1n){reviewedCliCache.delete(key);fail('LINK_FORBIDDEN');}
      if(!sameExactStat(stat,opened)){
        reviewedCliCache.delete(key);
        if(opened.dev!==stat.dev||opened.ino!==stat.ino)singleLinkStat(file);
        continue;
      }
      data=fs.readFileSync(fd);
      afterFd=fs.fstatSync(fd,{bigint:true});
      afterVisible=singleLinkStat(file);
    }finally{if(fd!==undefined)fs.closeSync(fd);}
    if(afterFd.nlink!==1n){reviewedCliCache.delete(key);fail('LINK_FORBIDDEN');}
    if(!afterFd.isFile()){reviewedCliCache.delete(key);fail('NON_REGULAR_FILE');}
    if(!afterVisible){reviewedCliCache.delete(key);continue;}
    if(!afterVisible.isFile()){reviewedCliCache.delete(key);fail('NON_REGULAR_FILE');}
    if(sameExactStat(opened,afterFd)&&sameExactStat(opened,afterVisible)){
      const parsed=json(data),fp=fingerprint(parsed);
      if(reviewedCliCache.size>256)reviewedCliCache.clear();
      reviewedCliCache.set(key,{dev:afterFd.dev,ino:afterFd.ino,size:afterFd.size,mtimeNs:afterFd.mtimeNs,ctimeNs:afterFd.ctimeNs,nlink:afterFd.nlink,cachedAtNs:nowNs(),cli:parsed,fp});
      return {cli:parsed,fp};
    }
    reviewedCliCache.delete(key);
  }
  reviewedCliCache.delete(key);
  fail('FILE_CHANGED_DURING_READ');
}
export function cliCheck(s,o={},preResolved=null,{readOnly=false}={}){
  const {version,entry}=preResolved??resolveReviewedHost(hostParams(s,o),{...hostOptions(o),readOnly});
  const {cli,fp}=readReviewedCliCached(s.reviewedCli),p=cli.admissionPin;
  if(p?.version!==1||p.program!==cli.program||!equal(p.prefixArgs,cli.args)||p.cliVersion!==version||p.files?.length!==3)fail('CLI_PIN_INVALID');
  for(const [name,file]of Object.entries({observer:'native-cli-admission.mjs',runGuard:'native-run-guard.mjs',lease:'terminal-lease.mjs'})){
    const digest=fileDigests(path.join(s.source,file))?.sha256??null;
    if(digest!==(name==='observer'?p.observerSha256:p.adapterSha256?.[name]))fail('CLI_PIN_LOCAL_CHANGED');
  }
  if(!equal(cli,entry.cli))fail('CLI_PIN_REVIEW_CHANGED');
  const runner=path.join(s.paseoInstallRoot,'resources','app.asar.unpacked','dist','daemon','node-entrypoint-runner.js');
  noLinks(runner);
  const pinned=p.files.find(file=>canonicalPath(file.path)===canonicalPath(runner));
  if(!pinned||(fileDigests(runner)?.sha256??null)!==pinned.sha256)fail('CLI_PIN_FILE_CHANGED');
  return readOnly?{cli,fp}:structuredClone(cli);
}
function maintenanceIdentity(s,o={},recovery=false,expected=null,{codeWrite=false,knownRecoveryCode=undefined}={}){
  let candidate=s;
  if(recovery){
    const rc=knownRecoveryCode===undefined?transaction(s).recoveryCode:knownRecoveryCode;
    if(rc){
      const tool=path.join(s.evidence,'recovery-code','tool');
      if(canonicalPath(import.meta.dirname)!==canonicalPath(path.join(tool,'deploy'))||!equal(rc,plannedRecoveryCode(s)))fail('RECOVERY_CODE_RUNTIME');
      candidate={...s,source:path.join(tool,'stage','terminal-chat')};
    }
  }
  const opts={...hostOptions(o),readOnly:true};
  let resolved;
  try{resolved=resolveReviewedHost(hostParams(candidate,o),opts);}
  catch(error){
    if(expected&&['REVIEWED_HOST_UNKNOWN','REVIEWED_HOST_BUILD_MISMATCH'].includes(error?.code)){
      const actual=(opts.readIdentity??readInstallIdentity)(candidate.paseoInstallRoot);
      if(actual.paseoExe?.sha256!==expected.host.exe||actual.appAsar?.sha256!==expected.host.asar)fail('REVIEWED_HOST_CHANGED');
    }
    throw error;
  }
  const host={version:resolved.version,exe:resolved.entry.installIdentity.paseoExe.sha256,asar:resolved.entry.installIdentity.appAsar.sha256};
  if(expected&&!equal(host,expected.host))fail('REVIEWED_HOST_CHANGED');
  const source=codeWrite?null:fingerprint(sourceCheck(candidate,o));
  const checkedCli=cliCheck(candidate,o,resolved,{readOnly:true});
  const cli=checkedCli.fp??fingerprint(checkedCli.cli);
  if(expected&&!codeWrite&&source!==expected.source)fail('REVIEWED_SOURCE_CHANGED');
  if(expected&&cli!==expected.cli)fail('REVIEWED_CLI_CHANGED');
  return {host,source,cli};
}
function maintenanceLocked(){
  throw Object.assign(Error('MIGRATION_LOCKED'),{code:'MIGRATION_LOCKED',next:'保留 migration.lock 和事务证据，核对锁主人的 PID 与 CreationDate。活进程先正常退出；身份无法核实时交主会话审查，勿手动删锁或按超时推定。'});
}
function readMaintenanceLock(file){
  try{noLinks(file);return bytes(file);}catch{return maintenanceLocked();}
}
function maintenanceLockTime(value){
  if(typeof value!=='string')return null;
  const timestamp=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d+))?(?:Z|[+-]\d\d:\d\d)$/i.exec(value);
  const millis=Date.parse(value);
  if(!timestamp||!Number.isFinite(millis))return null;
  return String(millis)+'/'+(timestamp[1]??'').slice(3).replace(/0+$/,'');
}
function maintenanceRecovery(file,raw,o){
  if(raw.length===0){
    const stat=fs.lstatSync(file);
    if(Date.now()-stat.mtimeMs<15000)maintenanceLocked();
    return {ok:true,lock:path.basename(file),reason:'empty-residue'};
  }
  let prior;
  try{prior=json(raw);}catch{return maintenanceLocked();}
  if(!Number.isSafeInteger(prior?.pid)||prior.pid<=0||typeof prior.token!=='string'||
     !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(prior.token))maintenanceLocked();
  const originalTime=maintenanceLockTime(prior.createdAt);
  if(originalTime===null)maintenanceLocked();
  let current;
  if(!o.boundaries?.processIdentity&&processPresence(prior.pid)===null)maintenanceLocked();
  try{current=(o.boundaries?.processIdentity??processIdentity)(prior.pid);}catch{return maintenanceLocked();}
  if(current!==null){
    const currentTime=maintenanceLockTime(current?.createdAt);
    if(current?.pid!==prior.pid||currentTime===null||currentTime===originalTime)maintenanceLocked();
  }
  return {ok:true,lock:path.basename(file),pid:prior.pid,createdAt:prior.createdAt,reason:current===null?'owner-dead':'pid-reused'};
}
function clearLegacyRecoveryClaim(file){
  const claim=file+'.recover';
  const stat=fs.lstatSync(claim,{throwIfNoEntry:false});
  if(!stat)return;
  if(!stat.isDirectory()||stat.isSymbolicLink()||Date.now()-stat.mtimeMs<15000)maintenanceLocked();
  try{fs.rmdirSync(claim);}catch(error){if(error.code!=='ENOENT')maintenanceLocked();}
}
async function withLegacyMaintenance(s,o,run,recovery=false,expected=null){
  validate(s,o);
  const initial=maintenanceIdentity(s,o,recovery,expected);
  const file=path.join(s.evidence,'migration.lock');
  fs.mkdirSync(s.evidence,{recursive:true});
  let before;
  try{before=fileLockSnapshot(file);}catch{return maintenanceLocked();}
  if(!before&&fs.existsSync(file))maintenanceLocked();
  const recovered=before?maintenanceRecovery(file,before.raw,o):null;
  const identity=requireToolIdentity(o,{commandDigest:false});
  const owner={pid:identity.pid,createdAt:identity.createdAt,token:randomUUID()};
  const data=JSON.stringify(owner);
  const guard=()=>maintenanceIdentity(s,o,recovery,initial);
  const acquired=await mutateLock(file,()=>{
    guard();
    const latest=fileLockSnapshot(file);
    if(before?(!latest||!sameLockFile(before.stat,latest.stat)||before.stat.mtimeNs!==latest.stat.mtimeNs||
       !before.raw.equals(latest.raw)):latest||fs.existsSync(file))maintenanceLocked();
    clearLegacyRecoveryClaim(file);
    if(before)writeLockRecord(file,data);
    else{
      try{publishExclusiveLock(file,data);}catch(error){if(error.code==='EEXIST')maintenanceLocked();throw error;}
    }
    return true;
  });
  if(!acquired)maintenanceLocked();
  try{
    guard();
    if(recovered)record(s,'migration-lock-recovery',recovered);
    const guardCodeWrite=(knownRecoveryCode)=>maintenanceIdentity(s,o,recovery,initial,{codeWrite:true,knownRecoveryCode});
    return await run(guard,initial,guardCodeWrite);
  }finally{
    releaseFileLock(file,owner);
  }
}

function ownedSettings(s,settings,command,mode){
  const v=structuredClone(settings);
  for(const event of commandEvents){
    let count=0;
    for(const group of v.hooks?.[event]??[]){if(!Array.isArray(group.hooks))fail('HOOK_SHAPE');group.hooks=group.hooks.flatMap(h=>{
      if(h.type==='command'&&h.command===command){count++;return mode==='suspend'?[]:[{...h,command:command.replace(/(--runtime\s+)"[^"]+"/,'$1"'+path.join(s.registry,'terminal-chat-runtime.json')+'"')}];}
      return [h];
    });}
    if(count!==1)fail('OWNED_HOOK_MISMATCH');
  }
  return v;
}
const commandArgs=command=>[...(command??'').matchAll(/"([^"]*)"|(\S+)/g)].map(m=>m[1]??m[2]);
const absoluteArgs=command=>commandArgs(command).filter(value=>path.win32.isAbsolute(value)).map(canonicalPath);
const hookFail=(code,events,reason)=>{const label=Array.isArray(events)?events.join('、'):events;throw Object.assign(Error(`${code}: ${label}：${reason}`),{code,next:`${label}：${reason}`});};
function looksOwnedCommand(s,command){
  if(typeof command!=='string')return false;
  const paths=absoluteArgs(command);
  const register=paths.includes(canonicalPath(path.join(s.install,'hook/register.mjs')));
  const runtime=command.includes('--runtime')&&[s.oldRuntime,path.join(s.registry,'terminal-chat-runtime.json')].some(file=>paths.includes(canonicalPath(file)));
  const marker=command.includes('--terminal-chat-owned-v1');
  return Number(register)+Number(runtime)+Number(marker)>=2;
}
function looksOwnedHttp(hook,event,runtime){
  if(hook?.type!=='http'||typeof hook.url!=='string')return false;
  let url;try{url=new URL(hook.url);}catch{return false;}
  const port=url.port?+url.port:url.protocol==='https:'?443:80;
  const loopback=['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  const marker=url.pathname==='/terminal-chat/'+event||
    equal(hook.headers,{'X-Paseo-Terminal-Id':'$PASEO_TERMINAL_ID'})&&equal(hook.allowedEnvVars,['PASEO_TERMINAL_ID']);
  return marker&&Number(url.protocol==='http:')+Number(loopback)+Number(port===runtime.hookPort)>=2;
}
const hookHash=hook=>sha(Buffer.from(JSON.stringify(hook)));
function globalHookEntry(s,hook,event,runtime,commands){
  if(hook?.type==='command'&&(commands.includes(hook.command)||looksOwnedCommand(s,hook.command))){
    if(!commandEvents.includes(event))hookFail('GLOBAL_HOOK_MODIFIED',event,'疑似本工具的 command 出现在非目标事件');
    if(!commands.includes(hook.command))hookFail('GLOBAL_HOOK_MODIFIED',event,'疑似被改过的我方钩子，command 与部署原值不一致');
    if(!equal(hook,{type:'command',command:hook.command,timeout:1}))hookFail('GLOBAL_HOOK_MODIFIED',event,'command 钩子存在额外字段或 timeout 被改');
    return {event,type:'command',command:hook.command,sha256:hookHash(hook),value:hook};
  }
  const url='http://127.0.0.1:'+runtime.hookPort+'/terminal-chat/'+event;
  if(hook?.type==='http'&&(hook.url===url||looksOwnedHttp(hook,event,runtime))){
    if(!httpEvents.includes(event))hookFail('GLOBAL_HOOK_MODIFIED',event,'疑似本工具的 http 钩子出现在非目标事件');
    if(hook.url!==url)hookFail('GLOBAL_HOOK_MODIFIED',event,'疑似被改过的我方钩子，URL 与部署原值不一致');
    if(!equal(hook,{type:'http',url,headers:{'X-Paseo-Terminal-Id':'$PASEO_TERMINAL_ID'},allowedEnvVars:['PASEO_TERMINAL_ID'],timeout:1}))hookFail('GLOBAL_HOOK_MODIFIED',event,'http 钩子 headers、allowedEnvVars 或 timeout 被改');
    return {event,type:'http',url,sha256:hookHash(hook),value:hook};
  }
  return null;
}
export function globalHookPlan(s,settings,runtime,manifest){
  const registryRuntime=path.join(s.registry,'terminal-chat-runtime.json');
  const legacyCommand=manifest?.owned?.command;
  // Match the v1 manifest and the exact r4 rewrite of its runtime argument.
  const commands=typeof legacyCommand==='string'
    ?[legacyCommand,legacyCommand.replace(/(--runtime\s+)"[^"]+"/,(_match,flag)=>flag+'"'+registryRuntime+'"')]
    :[expectedOwnedCommand(s,registryRuntime)];
  if(!Number.isInteger(runtime?.hookPort))fail('HOOK_PORT_REQUIRED');
  const hooks=settings?.hooks??{},found=[],counts=new Map();
  for(const event of [...commandEvents,...httpEvents]){
    const groups=hooks[event];if(groups===undefined)continue;if(!Array.isArray(groups))fail('HOOK_SHAPE');
    for(const group of groups){
      if(!group||typeof group!=='object'||!Array.isArray(group.hooks))fail('HOOK_SHAPE');
      for(const hook of group.hooks){const entry=globalHookEntry(s,hook,event,runtime,commands);if(!entry)continue;const count=(counts.get(event)??0)+1;if(count>1)hookFail('GLOBAL_HOOK_DUPLICATE',event,'重复的 owned 钩子');counts.set(event,count);found.push(entry);}
    }
  }
  for(const [event,groups]of Object.entries(hooks)){
    if(commandEvents.includes(event)||httpEvents.includes(event))continue;
    if(!Array.isArray(groups))fail('HOOK_SHAPE');
    for(const group of groups){if(!group||typeof group!=='object'||!Array.isArray(group.hooks))fail('HOOK_SHAPE');for(const hook of group.hooks)globalHookEntry(s,hook,event,runtime,commands);}
  }
  const missing=[...commandEvents,...httpEvents].filter(event=>!found.some(entry=>entry.event===event)).map(event=>`${event}(${commandEvents.includes(event)?'command':'http'})`);
  if(found.length===0)return {state:'absent',entries:[]};
  if(found.length!==commandEvents.length+httpEvents.length)hookFail('GLOBAL_HOOKS_INCOMPLETE',missing.join('、'),'上一轮钩子缺失或类型不符');
  const commandEntries=found.filter(entry=>entry.type==='command');
  if(new Set(commandEntries.map(entry=>entry.command)).size!==1){
    hookFail('GLOBAL_HOOK_MODIFIED',commandEntries.map(entry=>entry.event),'疑似被改过的我方钩子，三条 command 的部署原值不一致');
  }
  return {state:'present',entries:found};
}
function jsonSpans(text){
  let i=text.charCodeAt(0)===0xFEFF?1:0;
  const ws=()=>{while(i<text.length&&/\s/.test(text[i]))i++;};
  const str=()=>{const start=i;i++;while(i<text.length){const c=text[i];if(c==='\\'){i+=2;continue;}i++;if(c==='"')break;}return text.slice(start,i);};
  function value(){
    ws();const start=i;
    if(text[i]==='{'){i++;const members=[];ws();if(text[i]!=='}')for(;;){ws();const keyStart=i;const key=JSON.parse(str());ws();i++;const v=value();members.push({key,keyStart,end:v.end,value:v});ws();if(text[i]!==',')break;i++;}ws();i++;return {kind:'object',start,end:i,members};}
    if(text[i]==='['){i++;const elements=[];ws();if(text[i]!==']')for(;;){const v=value();elements.push({start:v.start,end:v.end,value:v});ws();if(text[i]!==',')break;i++;}ws();i++;return {kind:'array',start,end:i,elements};}
    if(text[i]==='"'){str();return {kind:'scalar',start,end:i};}
    const match=/^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null)/.exec(text.slice(i));if(!match)fail('SETTINGS_JSON_INVALID');i+=match[0].length;return {kind:'scalar',start,end:i};
  }
  const root=value();ws();if(i!==text.length)fail('SETTINGS_JSON_INVALID');return root;
}
function deletionRanges(node,supplied,kind){
  const items=kind==='member'?node.members:node.elements;
  const indices=[...new Set(supplied)].sort((a,b)=>a-b);
  if(!indices.length)return [];
  if(indices.length===items.length)return [[node.start+1,node.end-1]];
  const begin=index=>kind==='member'?items[index].keyStart:items[index].start;
  const ranges=[];let first=indices[0],last=indices[0];
  const flush=()=>{ranges.push(first===0?[begin(0),begin(last+1)]:[items[first-1].end,items[last].end]);};
  for(let index=1;index<indices.length;index++){
    if(indices[index]===last+1){last=indices[index];continue;}
    flush();first=last=indices[index];
  }
  flush();
  return ranges;
}
function globalHookDeletionSpans(text,plan,{commandsOnly=false}={}){
  if(plan.state==='absent')return [];
  const root=jsonSpans(text);
  if(root.kind!=='object')fail('HOOK_SHAPE');
  const hooksIndex=root.members.findIndex(member=>member.key==='hooks');
  if(hooksIndex<0||root.members.findLastIndex(member=>member.key==='hooks')!==hooksIndex)fail('HOOK_SHAPE');
  const hooksNode=root.members[hooksIndex].value;
  if(hooksNode.kind!=='object')fail('HOOK_SHAPE');
  const wanted=new Map(plan.entries.filter(entry=>!commandsOnly||entry.type==='command').map(entry=>[entry.event,entry.value]));
  const remaining=new Set(wanted.keys()),seenEvents=new Set();
  const ranges=[],eventDeletes=[];
  for(const [eventIndex,eventMember]of hooksNode.members.entries()){
    const event=eventMember.key,groups=eventMember.value;
    if(groups.kind!=='array'||seenEvents.has(event))fail('HOOK_SHAPE');
    seenEvents.add(event);
    if(!wanted.has(event))continue;
    const groupDeletes=[];
    for(const [groupIndex,groupElement]of groups.elements.entries()){
      const group=groupElement.value;
      if(group.kind!=='object')fail('HOOK_SHAPE');
      const hookMembers=group.members.filter(member=>member.key==='hooks');
      if(hookMembers.length!==1||hookMembers[0].value.kind!=='array')fail('HOOK_SHAPE');
      const hookArray=hookMembers[0].value,owned=[];
      for(const [hookIndex,hookElement]of hookArray.elements.entries()){
        const value=JSON.parse(text.slice(hookElement.start,hookElement.end));
        if(equal(wanted.get(event),value)){
          if(!remaining.delete(event))fail('HOOK_SHAPE');
          owned.push(hookIndex);
        }
      }
      if(owned.length&&owned.length===hookArray.elements.length)groupDeletes.push(groupIndex);
      else ranges.push(...deletionRanges(hookArray,owned,'element'));
    }
    if(groupDeletes.length&&groupDeletes.length===groups.elements.length)eventDeletes.push(eventIndex);
    else ranges.push(...deletionRanges(groups,groupDeletes,'element'));
  }
  if(remaining.size)fail('SETTINGS_REMOVAL_MISMATCH');
  if(eventDeletes.length&&eventDeletes.length===hooksNode.members.length)ranges.push(...deletionRanges(root,[hooksIndex],'member'));
  else ranges.push(...deletionRanges(hooksNode,eventDeletes,'member'));
  return ranges.sort((a,b)=>a[0]-b[0]);
}
function deletionByteRanges(text,spans){
  let offset=0,byteOffset=0;
  return spans.map(([start,end])=>{
    if(start<offset||end<=start||end>text.length)fail('HOOK_SHAPE');
    const from=byteOffset+Buffer.byteLength(text.slice(offset,start));
    byteOffset=from+Buffer.byteLength(text.slice(start,end));
    offset=end;
    return [from,byteOffset];
  });
}
function checkRemovalBytes(original,out,ranges){
  try{json(out);}catch{fail('SETTINGS_REMOVAL_INVALID');}
  const kept=[];
  let offset=0;
  for(const [start,end]of ranges){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<offset||end<=start||end>original.length)fail('SETTINGS_REMOVAL_MISMATCH');
    kept.push(original.subarray(offset,start));
    offset=end;
  }
  kept.push(original.subarray(offset));
  if(!Buffer.concat(kept).equals(out))fail('SETTINGS_REMOVAL_MISMATCH');
  return true;
}
export function verifyRemovalCandidate(original,out,plan,options){
  const text=original.toString('utf8');
  return checkRemovalBytes(original,out,deletionByteRanges(text,globalHookDeletionSpans(text,plan,options)));
}
function prepareGlobalHookRemoval(original,plan,options){
  const text=original.toString('utf8');
  if(!Buffer.from(text).equals(original))fail('SETTINGS_JSON_INVALID');
  const spans=globalHookDeletionSpans(text,plan,options);
  const ranges=deletionByteRanges(text,spans);
  let candidate=text;
  for(const [start,end]of [...spans].reverse())candidate=candidate.slice(0,start)+candidate.slice(end);
  const bytes=Buffer.from(candidate);
  checkRemovalBytes(original,bytes,ranges);
  return {bytes,ranges};
}
export function stripOwnedGlobalHooks(original,plan,options){
  return prepareGlobalHookRemoval(original,plan,options).bytes;
}
function globalHookPreview(plan){
  const slots=[...commandEvents.map(event=>({event,type:'command',basis:'--terminal-chat-owned-v1 + installed hook/register.mjs + --runtime'})),...httpEvents.map(event=>({event,type:'http',basis:'/terminal-chat/'+event+' + runtime.hookPort'}))];
  return {option:'remove',state:plan.state,entries:slots.map(row=>{const found=plan.entries.find(entry=>entry.event===row.event&&entry.type===row.type);return {...row,present:!!found,sha256:found?found.sha256:null};})};
}
function privateHookCommandMatches(s,command){
  if(typeof command!=='string')return false;
  const args=commandArgs(command);
  if(args.length!==5||args[2]!=='--runtime'||args[4]!=='--terminal-chat-owned-v1')return false;
  if(canonicalPath(args[0])!==canonicalPath(s.nodePath)||canonicalPath(args[1])!==canonicalPath(path.join(s.install,'hook/register.mjs')))return false;
  const runtimeFiles=[s.oldRuntime,path.join(s.registry,'terminal-chat-runtime.json')].map(canonicalPath);
  return path.win32.isAbsolute(args[3])&&runtimeFiles.includes(canonicalPath(args[3]));
}
async function assertPrivateHookSettings(s,runtime){
  const settingsFile=path.join(s.install,'hook-settings.mjs'),launcherFile=path.join(s.install,'managed-launcher.mjs');
  noLinks(settingsFile);noLinks(launcherFile);
  let generated;try{const module=await import(pathToFileURL(settingsFile).href);generated=module.hookSettings({port:runtime.hookPort,runtimeFile:path.join(s.registry,'terminal-chat-runtime.json')});}catch{fail('PRIVATE_HOOK_SETTINGS_INVALID');}
  const hooks=generated?.hooks??{};
  for(const event of commandEvents){
    const commands=(hooks[event]??[]).flatMap(group=>group.hooks??[]).filter(hook=>hook.type==='command');
    if(commands.length!==1||!privateHookCommandMatches(s,commands[0].command))fail('PRIVATE_HOOK_SETTINGS_INVALID');
  }
  for(const event of httpEvents){
    const rows=(hooks[event]??[]).flatMap(group=>group.hooks??[]).filter(hook=>hook.type==='http');
    if(rows.length!==1||rows[0].url!==`http://127.0.0.1:${runtime.hookPort}/terminal-chat/${event}`)fail('PRIVATE_HOOK_SETTINGS_INVALID');
  }
  const launcher=fs.readFileSync(launcherFile,'utf8');
  if(!launcher.includes('hookSettings')||!launcher.includes('--settings')||!launcher.includes('job.hookPort'))fail('PRIVATE_HOOK_SETTINGS_UNAVAILABLE');
  return true;
}
export async function registryGate(s,codeSource=s.source,settled=new Set()){
  const {inspectRegistry}=await import(pathToFileURL(path.join(codeSource,'tools/rollback-preflight.mjs')));
  const gate=inspectRegistry(s.registry),active=[];
  const state=json(bytes(path.join(s.registry,'bindings.json')));
  for(const [id,b]of Object.entries(state.bindings??{}))if(!b.archived&&!settled.has(id))active.push({terminalId:id,agentId:b.agentId,kind:b.managed?'managed':'traditional'});
  const managed=path.join(s.registry,'managed'),managedFinal=new Map();if(fs.existsSync(managed))for(const name of fs.readdirSync(managed).filter(n=>n.endsWith('.json'))){const b=json(bytes(path.join(managed,name)));if(typeof b.acpSessionId==='string'&&name===b.acpSessionId+'.json'&&['archived','closed','stopped','start-failed','recovery-missing'].includes(b.state))managedFinal.set(b.acpSessionId,b);if(!['archived','closed','stopped','start-failed','recovery-missing','close-timeout'].includes(b.state))active.push({sessionId:b.acpSessionId,agentId:b.agentId,state:b.state,kind:'managed'});}
  // A Claude that ran inside a managed terminal registers like a traditional
  // terminal. When its managed session already reached a final state the
  // owner has stopped that Claude, but a missed SessionEnd leaves ended=false
  // forever and no product flow can clear it. Count it as stale, not active,
  // only when it has no traditional binding and its managedSessionId names a
  // managed record in a final state (close-timeout stays blocked by the gate).
  const baseline=json(bytes(path.join(s.evidence,'active-baseline.json')));
  const activeStart=baseline.start==='active'&&baseline.version===1&&baseline.fingerprint===sha(JSON.stringify(s));
  const staleManaged=[];
  for(const name of Object.keys(registryTree(s)))if(!name.includes('/')&&name.endsWith('.json')){
    const b=json(bytes(path.join(s.registry,name)));
    if(b.v!==1||!b.terminalId||b.ended||state.bindings?.[b.terminalId]?.archived)continue;
    const final=managedFinal.get(b.managedSessionId);
    const hookIdentity=activeStart&&b.acpSessionId===undefined&&final?.v===1&&final.state==='archived'&&
      name===b.terminalId+'.json'&&b.terminalId===final.terminalId&&typeof b.managedAgentId==='string'&&
      !!b.managedAgentId&&b.managedAgentId===final.agentId&&typeof b.runId==='string'&&!!b.runId&&b.runId===final.runId;
    if(!state.bindings?.[b.terminalId]&&final&&(b.acpSessionId===b.managedSessionId||hookIdentity)){
      staleManaged.push({terminalId:b.terminalId,managedSessionId:b.managedSessionId,managedState:final.state});
      continue;
    }
    active.push({terminalId:b.terminalId,kind:'traditional-registration'});
  }
  const receipts=path.join(s.registry,'native-send-receipts');
  if(fs.existsSync(receipts)){
    const {nativeRunStatus}=await import(pathToFileURL(path.join(codeSource,'native-run-guard.mjs')));
    for(const sessionId of fs.readdirSync(receipts)){let rows;try{rows=nativeRunStatus({directory:s.registry,sessionId});}catch{fail('UNRESOLVED_NATIVE_RECEIPT');}if(rows.some(r=>r.phase!=='complete'))fail('UNRESOLVED_NATIVE_RECEIPT');}
  }
  return {gate,active,staleManaged};
}
const probe=(s,o)=>({processes:(o.boundaries?.inventory??inventory)(s),ports:(o.boundaries?.ports??ports)(s)});
const publicProcess=p=>({pid:p.pid,kind:p.kind,createdAt:p.createdAt,commandSha256:sha(p.command??'')});
function daemonMcp(s){const m=json(bytes(s.config)).daemon?.mcp??{};return {enabled:m.enabled??true,enabledExplicit:m.enabled!==undefined,injectIntoAgents:m.injectIntoAgents??false,injectExplicit:m.injectIntoAgents!==undefined,write:false};}
function inputs(s,o,source){return {spec:fingerprint(s),names:fingerprint(o.existingServerNames??[]),source,install:tree(s.install),registry:registryTree(s),files:Object.fromEntries([s.oldRuntime,s.settings,s.config,s.legacyManifest,s.reviewedCli].map(f=>[f,hash(bytes(f))]))};}
function migratedBase(s,readBytes=bytes){
  if(s.globalHooks!=='remove'||readBytes(s.oldRuntime))return null;
  const file=path.join(s.registry,'terminal-chat-runtime.json'),active=readBytes(file),manifest=json(readBytes(s.legacyManifest));
  if(!active||manifest.v!==2||manifest.status!=='superseded-by-m6-d1'||!Array.isArray(manifest.targets))return null;
  if(!equal(manifest.targets.map(canonicalPath),[s.settings,s.config,file].map(canonicalPath)))return null;
  return {runtime:json(active),manifest};
}
const expectedOwnedCommand=(s,runtimeFile)=>`"${s.nodePath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${runtimeFile}" --terminal-chat-owned-v1`;
export async function inspectSwitchStart(s,readBytes=bytes){
  const data=readBytes(s.config);
  if(data===null)fail('SWITCH_START_CONFIG_INVALID');
  let config;try{config=json(data);}catch{fail('SWITCH_START_CONFIG_INVALID');}
  const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
  if(!object(config)||
     ['agents','plugins'].some(key=>Object.hasOwn(config,key)&&!object(config[key]))||
     config.agents&&Object.hasOwn(config.agents,'providers')&&!object(config.agents.providers)||
     Object.hasOwn(config,'pluginsEnabled')&&typeof config.pluginsEnabled!=='boolean')fail('SWITCH_START_CONFIG_INVALID');
  const provider=Object.hasOwn(config.agents?.providers??{},'terminal-claude');
  const plugin=Object.hasOwn(config.plugins??{},'terminal-claude-provider');
  if(!provider&&!plugin)return 'paused';
  if(!provider||!plugin)fail('SWITCH_START_PARTIAL_CONFIG');
  const base=migratedBase(s,readBytes);
  if(!base||config.pluginsEnabled!==true||
     !equal(config.agents.providers['terminal-claude'],desiredProvider(s,base.runtime))||
     !equal(config.plugins['terminal-claude-provider'],{source:'directory',path:path.join(s.install,'provider'),enabled:true}))fail('SWITCH_START_OWNED_CONFIG');
  if(globalHookPlan(s,json(readBytes(s.settings)),base.runtime,base.manifest).state!=='absent')fail('SWITCH_START_GLOBAL_HOOKS');
  await assertPrivateHookSettings(s,base.runtime);
  return 'active';
}
export async function preflight(s,o={}){
  validate(s,o);
  checkLegacyCandidate(s,o);
  if(!checkBridgeNode(s))return {ok:false,phase:'preflight',blockers:['NODE_VERSION_UNSUPPORTED']};
  sourceCheck(s,o);cliCheck(s,o);
  if(bytes(path.join(s.evidence,'transaction.json'))||json(bytes(path.join(s.registry,'coordinator.lock'))).tool==='m6-d1'){
    await recoverToolLock(s,o,t=>{
      if(!t.maintenanceIdentity)fail('REVIEWED_IDENTITY_REQUIRED');
      maintenanceIdentity(s,o,false,t.maintenanceIdentity);
    });
  }
  const existing=bytes(path.join(s.evidence,'transaction.json'));
  if(existing){const t=transaction(s);if(['prepared','interrupted'].includes(t.status))return record(s,'preflight',{ok:false,phase:'preflight',blockers:['INTERRUPTED_TRANSACTION_ROLLBACK_REQUIRED'],next:'先运行 rollback 预览并审阅，再回退；不要重新 apply。'});}
  const base=migratedBase(s),runtimeFile=path.join(s.registry,'terminal-chat-runtime.json');
  if(!base&&!bytes(s.oldRuntime))fail('OLD_RUNTIME_REQUIRED');
  const runtime=base?base.runtime:json(bytes(s.oldRuntime));let endpoint;try{endpoint=new URL(runtime.url);}catch{fail('RUNTIME_URL_INVALID');}
  if(path.resolve(runtime.registry??'.').toLowerCase()!==path.resolve(s.registry).toLowerCase()||endpoint.protocol!=='ws:'||!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||!Number.isInteger(runtime.hookPort)||runtime.managedEnabled!==true)fail('RUNTIME_SHAPE_INVALID');
  const {gate,active,staleManaged}=await registryGate(s),observed=probe(s,o),mcp=daemonMcp(s),blockers=[];
  if(!mcp.enabled||!mcp.injectIntoAgents)blockers.push('DAEMON_MCP_NOT_INJECTING');
  if(active.length)blockers.push('ACTIVE_CONVERSATIONS');
  if(!gate.safe)blockers.push('ROLLBACK_GATE_BLOCKED: close-timeout 必须在旧 provider 下通过确认通知并恢复/停止的产品流程解除；归档记录也不能跳过');
  if(observed.processes.some(p=>p.kind!=='coordinator'))blockers.push('PASEO_NOT_FULLY_EXITED');
  if(observed.processes.filter(p=>p.kind==='coordinator').length>1)blockers.push('MULTIPLE_COORDINATORS');
  const lock=json(bytes(path.join(s.registry,'coordinator.lock')));
  if(lock.pid&&!observed.processes.some(p=>p.pid===lock.pid&&p.kind==='coordinator'))blockers.push('UNVERIFIED_COORDINATOR_LOCK');
  if(!lock.pid&&observed.processes.some(p=>p.kind==='coordinator'))blockers.push('MISSING_COORDINATOR_LOCK');
  const legacy=json(bytes(s.legacyManifest));
  const hookPlan=s.globalHooks==='remove'?globalHookPlan(s,json(bytes(s.settings)),runtime,legacy):null;
  if(base){
    const config=json(bytes(s.config));
    if(!equal(config.agents?.providers?.['terminal-claude'],desiredProvider(s,runtime)))blockers.push('OWNED_PROVIDER_MISMATCH');
    if(config.pluginsEnabled!==true||!equal(config.plugins?.['terminal-claude-provider'],{source:'directory',path:path.join(s.install,'provider'),enabled:true}))blockers.push('OWNED_PROVIDER_MISMATCH');
    if(hookPlan.state!=='absent')hookFail('GLOBAL_HOOKS_PRESENT',hookPlan.entries.map(entry=>entry.event).join('、'),'上一轮已移除后全局钩子又出现；先显式回退移除那一轮');
  }else{
    if(fs.existsSync(runtimeFile))blockers.push('MIGRATED_RUNTIME_ALREADY_EXISTS');
    if(legacy.v!==1||legacy.status!=='active'||!equal(legacy.targets?.map(canonicalPath),[s.settings,s.config,s.oldRuntime].map(canonicalPath)))blockers.push('LEGACY_MANIFEST_MISMATCH');
    const provider=json(bytes(s.config)).agents?.providers?.['terminal-claude'];if(!equal(provider,legacy.owned?.provider))blockers.push('OWNED_PROVIDER_MISMATCH');
    const command=legacy.owned?.command,args=[...(command??'').matchAll(/"([^"]*)"|(\S+)/g)].map(m=>m[1]??m[2]),at=args.indexOf('--runtime');
    if(typeof command!=='string'||!args.filter(path.win32.isAbsolute).map(canonicalPath).includes(canonicalPath(path.join(s.install,'hook/register.mjs')))||at<0||canonicalPath(args[at+1])!==canonicalPath(s.oldRuntime)||!args.includes('--terminal-chat-owned-v1'))fail('OWNED_COMMAND_INVALID');
    if(!hookPlan)ownedSettings(s,json(bytes(s.settings)),command,'suspend');
  }
  const result={version:1,phase:'preflight',ok:blockers.length===0,blockers,active,staleManagedRegistrations:staleManaged,rollbackGate:gate.counts,daemonMcp:mcp,processes:observed.processes.map(publicProcess),ports:observed.ports,specHash:fingerprint(s),namesHash:fingerprint(o.existingServerNames??[])};
  if(hookPlan)result.globalHooks=globalHookPreview(hookPlan);
  if(base)result.redeploy={base:'previous-cycle',oldRuntime:'absent',manifest:'v2',steps:['rewrite-runtime','remove-global-hooks']};
  result.recordHash=fingerprint(result);return record(s,'preflight',result);
}
export async function preview(s,o={}){
  return withLegacyMaintenance(s,o,(guard,identity)=>previewHeld(s,o,guard,identity));
}
async function previewHeld(s,o,maintenanceGuard,identity){
  validate(s,o);maintenanceGuard();const pf=readRecord(s,'preflight');if(!pf.ok||pf.specHash!==fingerprint(s)||pf.namesHash!==fingerprint(o.existingServerNames??[]))fail('PREFLIGHT_REQUIRED');
  const source=sourceCheck(s,o),cli=cliCheck(s,o);
  const base=migratedBase(s),r=base?base.runtime:json(bytes(s.oldRuntime)),old=json(bytes(s.legacyManifest)),settings=json(bytes(s.settings)),hookPlan=s.globalHooks==='remove'?globalHookPlan(s,settings,r,old):null;
  const baseKeys=['agents.providers.terminal-claude','pluginsEnabled','plugins.terminal-claude-provider','daemon.mcp (read only)','runtime (move + claudeMinVersion/paseoInstallRoot/paseoCli/nativeMcp*)','backup-manifest (v2 supersession)'];
  const baseSteps=['stop-verified-coordinator','lease-and-consistent-state-backup','replace-code-and-vendor',base?'rewrite-runtime':'migrate-runtime','write-provider-and-plugin'];
  const keys=hookPlan?['settings.hooks.{SessionStart,UserPromptSubmit,SessionEnd}[*].hooks[*].command','settings.hooks.{MessageDisplay,Stop,StopFailure}[*].hooks[*].url',...baseKeys]:['settings.hooks.{SessionStart,UserPromptSubmit,SessionEnd}[*].hooks[*].command',...baseKeys];
  const steps=hookPlan?['suspend-owned-hooks',...baseSteps,'remove-global-hooks','supersede-legacy-manifest','offline-verify']:['suspend-owned-hooks',...baseSteps,'restore-updated-hooks','supersede-legacy-manifest','offline-verify'];
  const wanted={version:1,phase:'preview',dryRun:true,maintenanceIdentity:identity,preflightHash:pf.recordHash,inputs:inputs(s,o,source),processes:pf.processes,daemonMcp:daemonMcp(s),keys,steps,coordinatorEnv:{TERMINAL_CHAT_RUNTIME:path.join(s.registry,'terminal-chat-runtime.json')},note:'不会启动 Paseo；启动后须以 verify --online 单独核对新 coordinator / vendor / MCP'};
  let hooksTarget;
  if(hookPlan)hooksTarget=Object.fromEntries(commandEvents.map(e=>[e,hookPlan.entries.find(x=>x.event===e&&x.type==='command')?.command??expectedOwnedCommand(s,base?path.join(s.registry,'terminal-chat-runtime.json'):s.oldRuntime)]));
  else{const hooks=ownedSettings(s,settings,old.owned.command,'final');hooksTarget=Object.fromEntries(commandEvents.map(e=>[e,hooks.hooks[e].flatMap(g=>g.hooks).find(h=>h.type==='command'&&h.command.includes('--terminal-chat-owned-v1')).command]));}
  wanted.targets={provider:desiredProvider(s,r),plugin:{source:'directory',path:path.join(s.install,'provider'),enabled:true},pluginsEnabled:true,hooks:hooksTarget,...(hookPlan?{globalHooks:globalHookPreview(hookPlan)}:{}),suspendedHooks:Object.fromEntries(commandEvents.map(e=>[e,[]])),runtime:{url:r.url,registry:s.registry,hookPort:r.hookPort,managedEnabled:r.managedEnabled,hiddenTerminal:r.hiddenTerminal,claudePath:s.claudePath,claudeMinVersion:s.claudeMinVersion,paseoInstallRoot:s.paseoInstallRoot,paseoCli:cli,nativeMcpPrivateRoot:s.privateRoot},oldRuntime:base?'不存在（上一轮已迁移）':'删除（原字节备份）',manifest:{v:2,status:'superseded-by-m6-d1',targets:[s.settings,s.config,path.join(s.registry,'terminal-chat-runtime.json')],predecessorSha256:hash(bytes(s.legacyManifest))},stopRequest:'已生成/哈希（有旧 owner 时）',lease:'已生成/哈希',codeFiles:codeTargets(s,source)};
  wanted.targets.runtimeRetained=Object.fromEntries(Object.keys(r).filter(k=>!Object.hasOwn(wanted.targets.runtime,k)&&k!=='claudeSha256').map(k=>[k,{action:'保留，值不公开',sha256:fingerprint(r[k])}]));wanted.targets.runtimeRemoved=['claudeSha256'];
  if(s.rehearsalFakeClaude)wanted.rehearsalFakeClaude={mode:'FAKE_ONLY_HASH_POLICY',program:s.claudePath,...s.rehearsalFakeClaude};
  maintenanceGuard();wanted.reviewHash=fingerprint(wanted);return record(s,'preview',wanted);
}
function checkPreview(s,o,p){const {reviewHash,...base}=p;if(!o.reviewHash||o.reviewHash!==reviewHash||fingerprint(base)!==reviewHash)fail('REVIEW_REQUIRED');}
function codeTargets(s,source){
  return Object.entries(source).map(([name,sha256])=>({file:path.join(s.install,name),sha256}));
}
function approvedInstall(s,preview){
  const files=preview.inputs?.source;
  if(!files||typeof files!=='object'||Array.isArray(files)||!equal(codeTargets(s,files),preview.targets?.codeFiles))fail('STALE_PREVIEW');
  return files;
}
function transaction(s){const t=readRecord(s,'transaction');if(t.specHash!==fingerprint(s))fail('TRANSACTION_SPEC_MISMATCH');return t;}
function plannedRecoveryCode(s){
  const file=path.join(s.evidence,'recovery-code','files.json');
  noLinks(file);
  const data=bytes(file);
  if(data===null)return null;
  const proof=json(data);
  if(proof.version!==1||proof.specHash!==fingerprint(s)||!/^[a-f0-9]{40}$/.test(proof.commit??''))
    fail('RECOVERY_CODE_PROOF');
  return {file,sha256:sha(data)};
}
export function desiredProvider(s,r){return {command:[s.nodePath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:path.join(s.registry,'terminal-chat-runtime.json'),TERMINAL_CHAT_REGISTRY:s.registry,TERMINAL_CHAT_DAEMON_URL:r.url,TERMINAL_CHAT_PASEO_CONFIG:s.config,TERMINAL_CHAT_LOG_DIR:s.registry}};}
function saveTx(s,t,{compact=false}={}){
  const file=path.join(s.evidence,'transaction.json');
  const data=compact?Buffer.from(JSON.stringify(t)+'\n'):encode(t);
  fs.mkdirSync(s.evidence,{recursive:true});
  atomic(file,data);
}
function lockOptions(s,t,beforeAcquire=()=>{}){return {transactionId:t.transactionId,onAcquire:owner=>{beforeAcquire();t.locks??=[];t.locks.push({...owner,state:'prepared'});saveTx(s,t);},onRelease:owner=>{const row=t.locks.find(x=>x.tokenSha256===owner.tokenSha256);row.state='released';saveTx(s,t);}};}
function lockRecoveryRefused(){
  throw Object.assign(Error('LOCK_RECOVERY_REFUSED'),{code:'LOCK_RECOVERY_REFUSED',next:'保留 lock 和 transaction.json；按 PID/CreationDate/命令行核对所有权。活进程通过正常产品退出或 stop-request 收拢；身份不全交主会话审查，勿手删锁或按超时推定。'});
}
export async function recoverToolLock(s,o={},checkIdentity=()=>{}){
  const file=path.join(s.registry,'coordinator.lock'),raw=bytes(file);if(!raw)return false;noLinks(file);
  let row,t;try{row=json(raw);t=transaction(s);}catch{return lockRecoveryRefused();}
  if(row.tool!=='m6-d1'||typeof row.transactionId!=='string'||!Number.isSafeInteger(row.pid)||!row.createdAt||!row.commandSha256||typeof row.token!=='string'||row.tokenSha256!==sha(row.token)||row.transactionId!==t.transactionId||s.excludePids?.includes(row.pid))return lockRecoveryRefused();
  const expected=t.locks?.find(x=>x.tool===row.tool&&x.transactionId===row.transactionId&&x.pid===row.pid&&x.createdAt===row.createdAt&&x.commandSha256===row.commandSha256&&x.tokenSha256===row.tokenSha256&&['prepared','recovery-prepared'].includes(x.state));
  if(!expected)return lockRecoveryRefused();let current;try{current=(o.boundaries?.processIdentity??processIdentity)(row.pid);}catch{return lockRecoveryRefused();}
  if(current&&(current.pid!==row.pid||!current.createdAt||!current.commandSha256||current.createdAt===row.createdAt))return lockRecoveryRefused();
  checkIdentity(t);
  expected.state='recovery-prepared';saveTx(s,t);
  if(hash(bytes(file))!==hash(raw))return lockRecoveryRefused();fs.unlinkSync(file);
  expected.state='recovered';expected.recoveryReason=current?'pid-reused':'pid-not-found';t.status='interrupted';saveTx(s,t);
  record(s,'lock-recovery',{ok:true,transactionId:t.transactionId,pid:row.pid,createdAt:row.createdAt,commandSha256:row.commandSha256,reason:expected.recoveryReason});return true;
}
export function stopBudgetMs(s){const budget=s.stopTimeoutMs??120000;if(!Number.isSafeInteger(budget)||budget<120000)fail('STOP_TIMEOUT_INVALID');return budget;}
async function writeOp(s,t,label,file,after,assertOwner,expected=hash(bytes(file)),{afterHash=undefined,compactTx=false}={}){
  if(assertOwner&&!(await assertOwner()))fail('LEASE_LOST');
  noLinks(file);
  const before=expected===null?(singleLinkStat(file)===null?null:bytes(file)):bytes(file);
  if(hash(before)!==expected)fail('STALE_WRITE');
  const op={label,file,before:store(s,before,expected??undefined),after:store(s,after,afterHash),status:'prepared'};t.ops.push(op);saveTx(s,t,{compact:compactTx});
  atomic(file,after,op.before);op.status='applied';saveTx(s,t,{compact:compactTx});
  // Test-only observation boundary; the command-line entry has no injection flag.
  if(t.afterWrite)await t.afterWrite(op);
  return op;
}
function shutdownInputs(s,expected,pid,createdAt){
  if(!equal(registryTree(s),expected))fail('STALE_REGISTRY');
  const owners=Object.keys(expected).filter(name=>{
    if(!/^interaction-owners\/[a-f0-9-]{36}\.json$/.test(name))return false;
    const b=bytes(path.join(s.registry,name));if(hash(b)!==expected[name])fail('STALE_REGISTRY');let value;try{value=json(b);}catch{return false;}
    return equal(Object.keys(value).sort(),['pid','token','startedAt','processCreated'].sort())&&value.pid===pid&&value.token===path.basename(name,'.json')&&value.processCreated===null&&Number.isSafeInteger(value.startedAt)&&value.startedAt>=Date.parse(createdAt)&&value.startedAt<=Date.now();
  });if(owners.length>1)fail('STALE_REGISTRY');
  return Object.fromEntries([`terminal-chat-coordinator-${pid}.ndjson`,'native-mcp-context.json','native-mcp-status.json',...owners].map(name=>{
    const b=bytes(path.join(s.registry,name));if(hash(b)!==(expected[name]??null))fail('STALE_REGISTRY');return [name,store(s,b)];
  }));
}
function shutdownLog(before,after,stop){
  const prefix=before??Buffer.alloc(0);if(!after||after.length<=prefix.length||!after.subarray(0,prefix.length).equals(prefix)||prefix.length&&prefix.at(-1)!==10||after.at(-1)!==10)fail('STALE_REGISTRY');
  let rows;try{rows=new TextDecoder('utf-8',{fatal:true}).decode(after.subarray(prefix.length)).trimEnd().split('\n').map(line=>JSON.parse(line));}catch{fail('STALE_REGISTRY');}
  const at=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&Date.parse(v)>=Date.parse(stop.requestedAt)&&Date.parse(v)<=Date.parse(stop.exitedAt);
  const keys=(v,wanted)=>equal(Object.keys(v).sort(),wanted.sort());let seenStop=false,seenDropped=false;
  for(const row of rows){
    if(!row||row.pid!==stop.owner.pid||!at(row.at)||row.direction!==row.event||seenDropped)fail('STALE_REGISTRY');
    const optional=row.dropped===undefined?[]:['dropped'];if(row.dropped!==undefined&&(!Number.isSafeInteger(row.dropped)||row.dropped<1))fail('STALE_REGISTRY');
    if(row.event==='stop'){
      if(seenStop||!keys(row,['at','pid','offlineMs','event','direction','message',...optional])||!Number.isSafeInteger(row.offlineMs)||row.offlineMs<0||!equal(row.message,{offlineMs:row.offlineMs}))fail('STALE_REGISTRY');seenStop=true;
    }else if(row.event==='log-counters'){
      if(!seenStop||!keys(row,['at','pid','counters','event','direction','message',...optional])||!Array.isArray(row.counters)||row.counters.length<1||row.counters.length>16||!equal(row.message,{counters:row.counters}))fail('STALE_REGISTRY');
      // count() always emitted the first event before it can flush counters.
      let prior;try{prior=prefix.toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse);}catch{fail('STALE_REGISTRY');}
      for(const c of row.counters)if(!keys(c,['event','key','count'])||!prior.some(r=>r.pid===stop.owner.pid&&r.event===c.event&&r.count===1)||typeof c.key!=='string'||c.key.length>160||!Number.isSafeInteger(c.count)||c.count<1)fail('STALE_REGISTRY');
    }else if(row.event==='log-dropped'){
      if(!seenStop||!keys(row,['at','pid','totalDropped','event','direction','message',...optional])||!Number.isSafeInteger(row.totalDropped)||row.totalDropped<1||!equal(row.message,{totalDropped:row.totalDropped}))fail('STALE_REGISTRY');seenDropped=true;
    }else fail('STALE_REGISTRY');
  }if(!seenStop)fail('STALE_REGISTRY');return after.length-prefix.length;
}
// Derive the accepted map from the reviewed map and a strict, owner-bound
// shutdown whitelist. Never replace it with an unverified fresh snapshot.
function registryAfterStop(s,t,expected,request){
  if(!request){if(!equal(registryTree(s),expected))fail('STALE_REGISTRY');return {...expected};}
  const stop=t.coordinatorStops.find(x=>x.id===request.coordinatorStopId);if(!stop||stop.status!=='exited'||!equal(stop.registryBefore,expected))fail('STALE_REGISTRY');
  const actual=registryTree(s),accepted={...expected},changes=[];
  for(const name of new Set([...Object.keys(expected),...Object.keys(actual)]))if(expected[name]!==actual[name]){
    if(!Object.hasOwn(stop.filesBefore,name))fail('STALE_REGISTRY');
    const before=load(s,stop.filesBefore[name]),after=bytes(path.join(s.registry,name));if(hash(after)!==(actual[name]??null))fail('STALE_REGISTRY');let appendBytes=0;
    if(name.startsWith('interaction-owners/')){if(after!==null)fail('STALE_REGISTRY');delete accepted[name];changes.push({file:path.join(s.registry,name),before:stop.filesBefore[name],after:null,appendBytes:0});continue;}
    if(!after)fail('STALE_REGISTRY');
    if(name.endsWith('.ndjson'))appendBytes=shutdownLog(before,after,stop);
    else{
      if(!before)fail('STALE_REGISTRY');let b,a;try{b=json(before);a=json(after);}catch{fail('STALE_REGISTRY');}
      if(b.pid!==stop.owner.pid||a.pid!==stop.owner.pid)fail('STALE_REGISTRY');
      if(name==='native-mcp-context.json'){
        if(sha(b.bootToken??'')!==stop.lockTokenSha256||!equal(a,{...b,connectionNonce:null,ready:false}))fail('STALE_REGISTRY');
      }else{
        const at=Date.parse(a.at);if(sha(b.token??'')!==stop.lockTokenSha256||!equal(a,{version:1,pid:b.pid,token:b.token,state:'unavailable',code:'MCP_COORDINATOR_STOPPED',at:a.at})||!Number.isFinite(at)||at<Date.parse(stop.requestedAt)||at>Date.parse(stop.exitedAt))fail('STALE_REGISTRY');
      }
    }
    accepted[name]=actual[name];changes.push({file:path.join(s.registry,name),before:stop.filesBefore[name],after:store(s,after),appendBytes});
  }
  if(!equal(actual,accepted))fail('STALE_REGISTRY');stop.changes=changes;stop.status='accepted';saveTx(s,t);return accepted;
}
export async function stopCoordinator(s,o,reviewed,t,expected=registryTree(s),phase='auxiliary-stop'){
  const procs=(o.boundaries?.inventory??inventory)(s);
  if(procs.some(p=>p.kind!=='coordinator'))fail('PASEO_NOT_FULLY_EXITED');
  const old=procs.find(p=>p.kind==='coordinator');if(!old){if(fs.existsSync(path.join(s.registry,'coordinator.lock')))fail('UNVERIFIED_COORDINATOR_LOCK');return;}
  const approved=reviewed.find(p=>p.pid===old.pid);
  if(!approved||!equal(publicProcess(old),approved))fail('PROCESS_IDENTITY_CHANGED');
  const lockFile=path.join(s.registry,'coordinator.lock'),lock=json(bytes(lockFile));if(lock.pid!==old.pid||typeof lock.token!=='string')fail('COORDINATOR_LOCK_MISMATCH');
  // No kill path. Product stop-request carries the opaque token only on disk.
  const stop={id:randomUUID(),phase,owner:approved,lockTokenSha256:sha(lock.token),registryBefore:{...expected},filesBefore:shutdownInputs(s,expected,old.pid,approved.createdAt),requestedAt:new Date().toISOString(),status:'requested'};
  t.coordinatorStops??=[];t.coordinatorStops.push(stop);saveTx(s,t);
  const request=await writeOp(s,t,'stop-request',path.join(s.registry,'stop-request.json'),encode({token:lock.token}));request.coordinatorStopId=stop.id;saveTx(s,t);
  const now=o.boundaries?.now??Date.now,sleep=o.boundaries?.sleep??(ms=>new Promise(r=>setTimeout(r,ms)));
  const started=now(),end=started+stopBudgetMs(s);
  while(now()<end){const current=(o.boundaries?.inventory??inventory)(s);if(current.some(p=>p.kind!=='coordinator'))fail('PASEO_RESTARTED_DURING_STOP');if(current.some(p=>!equal(publicProcess(p),approved)))fail('PROCESS_IDENTITY_CHANGED');if(!current.some(p=>p.pid===old.pid)&&!fs.existsSync(lockFile)){t.stopElapsedMs=now()-started;stop.exitedAt=new Date().toISOString();stop.elapsedMs=t.stopElapsedMs;stop.status='exited';saveTx(s,t);return request;}await sleep(500);}
  const error=Object.assign(Error('COORDINATOR_STOP_TIMEOUT'),{code:'COORDINATOR_STOP_TIMEOUT',next:'已安全停下，没有 kill。保留证据，核对同一 PID/CreationDate 与 stop-request 是否匹配；等待其正常释放锁后，先审阅 rollback，不直接重跑 apply。'});throw error;
}
function copySnapshot(s,t,name,map){
  const snapshot={};for(const [file,digest]of Object.entries(map)){const b=bytes(path.join(s.registry,file));if(hash(b)!==digest)fail('STALE_REGISTRY');snapshot[file]=store(s,b);}
  t[name]=snapshot;saveTx(s,t);
  if(!equal(registryTree(s),map))fail('STALE_REGISTRY');
}
function requireToolIdentity(o,{commandDigest=true}={}){
  let identity;try{identity=(o.boundaries?.processIdentity??processIdentity)(process.pid);}catch{/* Refuse before suspending hooks or creating a transaction. */}
  if(!identity||identity.pid!==process.pid||!Number.isFinite(Date.parse(identity.createdAt))||commandDigest&&!/^[a-f0-9]{64}$/.test(identity.commandSha256??''))throw Object.assign(Error('TOOL_PROCESS_IDENTITY_UNAVAILABLE'),{code:'TOOL_PROCESS_IDENTITY_UNAVAILABLE',next:'PowerShell CIM 必须可查询工具自身 PID、CreationDate 和命令行。恢复查询能力后重新预览；本次未改目标文件，不以 PID 或进程名代替精确身份。'});
  return identity;
}
export async function apply(s,o={}){
  validate(s,o);checkLegacyCandidate(s,o);
  if(!checkBridgeNode(s))fail('NODE_VERSION_UNSUPPORTED');
  const reviewed=readRecord(s,'preview');checkPreview(s,o,reviewed);
  if(!reviewed.maintenanceIdentity)fail('REVIEWED_IDENTITY_REQUIRED');
  return withLegacyMaintenance(s,o,(guard,identity,guardCodeWrite)=>applyHeld(s,o,guard,guardCodeWrite),false,reviewed.maintenanceIdentity);
}
async function applyHeld(s,o,maintenanceGuard,guardCodeWrite){
  validate(s,o);maintenanceGuard();checkLegacyCandidate(s,o);
  if(!checkBridgeNode(s))fail('NODE_VERSION_UNSUPPORTED');
  const p=readRecord(s,'preview');checkPreview(s,o,p);const pf=readRecord(s,'preflight');if(!pf.ok||pf.recordHash!==p.preflightHash)fail('PREFLIGHT_REQUIRED');
  const source=sourceCheck(s,o);cliCheck(s,o);if(!equal(inputs(s,o,source),p.inputs))fail('STALE_PREVIEW');
  const approved=approvedInstall(s,p);
  const observation=probe(s,o);if(!equal(observation.processes.map(publicProcess),p.processes))fail('PROCESS_IDENTITY_CHANGED');
  if(!daemonMcp(s).enabled||!daemonMcp(s).injectIntoAgents)fail('DAEMON_MCP_NOT_INJECTING');
  const check=await registryGate(s);if(check.active.length||!check.gate.safe)fail('ACTIVE_OR_UNSAFE_REGISTRY');
  if(fs.existsSync(s.backup)||fs.existsSync(path.join(s.evidence,'transaction.json')))fail('FRESH_BACKUP_REQUIRED');
  const original=bytes(s.settings),manifest=bytes(s.legacyManifest),oldRuntime=bytes(s.oldRuntime);
  if([ [s.settings,original], [s.legacyManifest,manifest], [s.oldRuntime,oldRuntime] ]
    .some(([file,data])=>hash(data)!==p.inputs.files[file]))fail('STALE_PREVIEW');
  const legacy=json(manifest),base=migratedBase(s),runtime=base?base.runtime:json(oldRuntime),oldCommand=legacy.owned?.command;
  const settings=json(original),hookPlan=s.globalHooks==='remove'?globalHookPlan(s,settings,runtime,legacy):null;
  if(hookPlan&&!equal(globalHookPreview(hookPlan),p.targets.globalHooks))fail('STALE_PREVIEW');
  let hookData=null;
  if(hookPlan?.state==='present'){
    hookData={suspend:prepareGlobalHookRemoval(original,hookPlan,{commandsOnly:true}),final:prepareGlobalHookRemoval(original,hookPlan)};
  }
  const globalHooks=hookPlan?{mode:'remove',state:hookPlan.state,entries:p.targets.globalHooks.entries,removed:hookPlan.entries.length}:null;
  if(hookData)globalHooks.deletions={originalSha256:hash(original),suspend:hookData.suspend.ranges,final:hookData.final.ranges};
  const recoveryCode=plannedRecoveryCode(s);
  if(o.recoveryCodeSha256!==undefined&&o.recoveryCodeSha256!==recoveryCode?.sha256)
    fail('RECOVERY_CODE_PROOF');
  requireToolIdentity(o);maintenanceGuard();protect(s.backup);
  const t={version:1,transactionId:randomUUID(),phase:'apply',status:'prepared',specHash:fingerprint(s),reviewHash:p.reviewHash,maintenanceIdentity:p.maintenanceIdentity,ops:[],originalInstall:p.inputs.install,daemonMcp:p.daemonMcp,coordinatorEnv:p.coordinatorEnv,coordinatorBefore:p.processes.find(x=>x.kind==='coordinator')??null,...(globalHooks?{globalHooks}:{})};
  if(recoveryCode)t.recoveryCode=recoveryCode;
  Object.defineProperty(t,'afterWrite',{value:o.boundaries?.afterWrite,enumerable:false});maintenanceGuard();saveTx(s,t);
  const disposeSignals=installTransactionSignals(t,()=>saveTx(s,t));
  try{
    // Quiesce hook autostart before stopping coordinator or replacing any code.
    const suspendData=hookPlan?(hookData?hookData.suspend.bytes:original):encode(ownedSettings(s,settings,oldCommand,'suspend'));
    maintenanceGuard();await writeOp(s,t,'suspend-hooks',s.settings,suspendData,null,p.inputs.files[s.settings]);
    maintenanceGuard();const stopped=await stopCoordinator(s,o,p.processes,t,p.inputs.registry,'apply');
    await withRegistryLock(s,async owner=>{
      const expectedRegistry=registryAfterStop(s,t,p.inputs.registry,stopped);
      const guard=async(checkIdentity=maintenanceGuard)=>{checkIdentity();if(!(await owner()))fail('LEASE_LOST');if((o.boundaries?.inventory??inventory)(s).length)fail('PROCESS_REAPPEARED');if(!equal(registryTree(s),expectedRegistry))fail('STALE_REGISTRY');};
      await guard();copySnapshot(s,t,'originalRegistry',registryTree(s));
      const before=tree(s.install);
      if(!equal(before,p.inputs.install))fail('STALE_INSTALL');
      if(!equal(tree(s.source),approved))fail('STALE_SOURCE');
      // The approved pre-install tree also determines which retired files to remove.
      const codeWork=[];
      for(const name of new Set([...Object.keys(p.inputs.install),...Object.keys(approved)])){
        const previous=Object.hasOwn(before,name)?before[name]:null;
        const target=Object.hasOwn(approved,name)?approved[name]:null;
        if(previous!==target)codeWork.push({name,previous,target});
      }
      for(const {name,previous,target} of codeWork){
        await guard(guardCodeWrite);
        let data=null;
        if(target!==null){
          const file=path.join(s.source,name);
          noLinks(file);
          data=bytes(file);
          if(data===null)fail('CANDIDATE_FILES');
          if(hash(data)!==target)fail('CANDIDATE_HASH');
        }
        await writeOp(s,t,'code',path.join(s.install,name),data,owner,previous,{afterHash:target,compactTx:true});
      }
      saveTx(s,t);
      if(!equal(tree(s.install),approved))fail('CODE_READBACK_FAILED');
      await guard();
      const cli=cliCheck(s,o),newRuntime={...runtime,registry:s.registry,claudePath:s.claudePath,claudeMinVersion:s.claudeMinVersion,paseoInstallRoot:s.paseoInstallRoot,paseoCli:cli,nativeMcpPrivateRoot:s.privateRoot};
      if(s.rehearsalFakeClaude){newRuntime.claudeSha256=s.rehearsalFakeClaude.sha256;newRuntime.claudeArgs=[s.rehearsalFakeClaude.script];newRuntime.launcherEnv={...runtime.launcherEnv,M6_FAKE_ROOT:s.rehearsalFakeClaude.state};}else delete newRuntime.claudeSha256;
      const runtimeFile=path.join(s.registry,'terminal-chat-runtime.json');
      await writeOp(s,t,'new-runtime',runtimeFile,encode(newRuntime),owner,p.inputs.registry['terminal-chat-runtime.json']??null);
      expectedRegistry['terminal-chat-runtime.json']=t.ops.at(-1).after;
      if(!base)await writeOp(s,t,'old-runtime',s.oldRuntime,null,owner,p.inputs.files[s.oldRuntime]);
      const config=json(bytes(s.config));if(hash(bytes(s.config))!==p.inputs.files[s.config])fail('STALE_CONFIG');
      config.agents.providers['terminal-claude']=desiredProvider(s,runtime);
      config.pluginsEnabled=true;config.plugins??={};config.plugins['terminal-claude-provider']={source:'directory',path:path.join(s.install,'provider'),enabled:true};
      await writeOp(s,t,'config',s.config,encode(config),owner,p.inputs.files[s.config]);
      const finalData=hookPlan?(hookData?hookData.final.bytes:original):encode(ownedSettings(s,settings,oldCommand,'final'));
      await writeOp(s,t,'final-hooks',s.settings,finalData,owner,t.ops.find(x=>x.label==='suspend-hooks').after);
      await writeOp(s,t,'legacy-manifest',s.legacyManifest,encode({v:2,status:'superseded-by-m6-d1',targets:[s.settings,s.config,path.join(s.registry,'terminal-chat-runtime.json')],predecessorSha256:p.inputs.files[s.legacyManifest],transaction:path.join(s.evidence,'transaction.json'),daemonMcp:p.daemonMcp}),owner,p.inputs.files[s.legacyManifest]);
      t.appliedRegistry=registryTree(s);await guard();
      if(!equal(tree(s.source),approved))fail('STALE_SOURCE');
      if(!equal(tree(s.install),approved))fail('CODE_READBACK_FAILED');
      t.installed=approved;t.status='applied';t.appliedAt=new Date().toISOString();saveTx(s,t);
    },lockOptions(s,t,maintenanceGuard));
    maintenanceGuard();return record(s,'apply',{ok:true,steps:t.ops.length,coordinatorEnv:t.coordinatorEnv,next:'用户启动 Paseo，再运行 verify --online。未启动任何服务。'});
  }catch(error){t.status='interrupted';t.errorCode=error.code??'APPLY_FAILED';if(error.publicWindow)t.publicCertificateWindow=error.publicWindow;saveTx(s,t);throw error;}finally{disposeSignals();}
}

// Three-way inverse: only values actually written by this transaction are
// reverted. Independent edits survive; changes to owned values block rollback.
export function inverse(before,after,current){
  if(equal(before,after))return current;if(equal(current,after))return before;if(equal(current,before))return current;
  const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
  if(obj(before)&&obj(after)&&obj(current)){
    const out=structuredClone(current);for(const k of new Set([...Object.keys(before),...Object.keys(after)]))if(!equal(before[k],after[k])){const v=inverse(before[k],after[k],current[k]);if(v===undefined)delete out[k];else out[k]=v;}return out;
  }
  if(Array.isArray(before)&&Array.isArray(after)&&Array.isArray(current)){
    const out=structuredClone(current);
    if(before.length===after.length){for(let i=0;i<after.length;i++)if(!equal(before[i],after[i]))out[i]=inverse(before[i],after[i],out[i]);return out;}
    for(const item of after)if(!before.some(x=>equal(x,item))){const i=out.findIndex(x=>equal(x,item));if(i<0)fail('OWNED_VALUE_EDITED');out.splice(i,1);}
    for(let i=0;i<before.length;i++)if(!after.some(x=>equal(x,before[i]))&&!out.some(x=>equal(x,before[i])))out.splice(Math.min(i,out.length),0,before[i]);return out;
  }
  fail('OWNED_VALUE_EDITED');
}
function settingsWithFormat(current,value){
  const text=current.toString('utf8');
  if(!Buffer.from(text).equals(current))return null;
  const endings=new Set(text.match(/\r\n|\r|\n/g));
  if(endings.size>1)return null;
  const bom=text.startsWith('\uFEFF')?'\uFEFF':'';
  const [newline]=endings;
  if(!newline)return Buffer.from(bom+JSON.stringify(value));
  const trailing=text.endsWith(newline)?newline:'';
  return Buffer.from(bom+JSON.stringify(value,null,2).replaceAll('\n',newline)+trailing);
}
function settingsRollbackSuspension(s,t,current){
  if(!current)return null;
  let settings;try{settings=json(current);}catch{return null;}
  if(t.globalHooks?.mode==='remove'){
    const entries=[];
    for(const event of commandEvents){
      const slot=t.globalHooks.entries?.find(entry=>entry.event===event&&entry.type==='command'&&entry.present);
      const groups=settings?.hooks?.[event];
      if(!slot||!Array.isArray(groups))continue;
      for(const group of groups)if(Array.isArray(group?.hooks)){
        for(const value of group.hooks)if(hookHash(value)===slot.sha256)entries.push({event,type:'command',value});
      }
    }
    if(!entries.length)return null;
    return prepareGlobalHookRemoval(current,{state:'present',entries}).bytes;
  }
  if(!settings)return null;
  for(const event of commandEvents)for(const group of settings.hooks?.[event]??[]){
    group.hooks=group.hooks.filter(hook=>!(hook.type==='command'&&hook.command?.includes('--terminal-chat-owned-v1')&&hook.command.includes(path.join(s.install,'hook/register.mjs'))));
  }
  return encode(settings);
}
function reverseOps(s,t,{start=0,settingsRecovery,strictBytes=false}={}){
  const virtual=new Map,changes=[];
  if(settingsRecovery)virtual.set(s.settings,settingsRecovery.current);
  for(let i=t.ops.length-1;i>=start;i--){const op=t.ops[i];if(op.status==='undone')continue;
    const isCode=op.label==='code';
    const current=virtual.has(op.file)?virtual.get(op.file):bytes(op.file);
    const currentHash=hash(current);
    const before=load(s,op.before);
    let after;
    if(isCode){verifyBackupObject(s,op.after);}else{after=load(s,op.after);}
    let restored;
    if(op.label==='config'){
      const b=json(before),a=json(after),c=json(current);
      for(const get of [v=>v.agents?.providers?.['terminal-claude'],v=>v.plugins?.['terminal-claude-provider']])if(!equal(get(c),get(a))&&!equal(get(c),get(b)))fail('OWNED_VALUE_EDITED');
    }
    const recoverSettings=settingsRecovery&&op.file===s.settings;
    if(strictBytes&&currentHash!==op.before&&currentHash!==op.after)fail('OWNED_FILE_EDITED');
    if(recoverSettings&&op.before===op.after)restored=current;
    else if(currentHash===op.before)restored=current;
    else if(currentHash===op.after)restored=before;
    else if(['config','final-hooks','suspend-hooks','rollback-suspend-hooks','renew-suspend-hooks','renew-restore-hooks'].includes(op.label)){
      let currentJson=null;
      try{currentJson=json(current);}catch{if(op.label==='config')fail('OWNED_FILE_EDITED');}
      if(currentJson===null){
        restored=before;
        if(recoverSettings)settingsRecovery.mode='replace';
      }else{
        const merged=inverse(json(before),json(after),currentJson);
        if(!recoverSettings)restored=encode(merged);
        else if(equal(merged,currentJson))restored=current;
        else{
          const formatted=current?settingsWithFormat(current,merged):null;
          restored=formatted??before;
          if(!formatted)settingsRecovery.mode='replace';
          else if(settingsRecovery.mode!=='replace')settingsRecovery.mode='merge';
        }
      }
    }else fail('OWNED_FILE_EDITED');
    virtual.set(op.file,restored);changes.push({index:i,file:op.file,before:currentHash,after:hash(restored),bytes:restored});
  }return changes;
}
function rollbackManualRequired(t){
  throw Object.assign(Error('ROLLBACK_REGISTRY_UNSNAPSHOTTED'),{code:'ROLLBACK_REGISTRY_UNSNAPSHOTTED',differences:t.rollbackBlocked?.differences});
}
function legacyTransactionIdentity(s,o,t){
  const raw=bytes(path.join(s.evidence,'preview.json'));
  if(!raw){
    maintenanceIdentity(s,o,true);
    if(t.status==='manualRequired'&&t.recoveryCode)rollbackManualRequired(t);
    fail('REVIEWED_IDENTITY_REQUIRED');
  }
  const reviewed=json(raw);checkPreview(s,{reviewHash:t.reviewHash},reviewed);
  if(!reviewed.maintenanceIdentity||!equal(t.maintenanceIdentity,reviewed.maintenanceIdentity))fail('REVIEWED_IDENTITY_REQUIRED');
  return reviewed.maintenanceIdentity;
}
export async function withRollbackLease(s,o,run){
  validate(s,o);
  const t=transaction(s),id=t.transactionId,expected=legacyTransactionIdentity(s,o,t);
  if(t.status==='manualRequired')rollbackManualRequired(t);
  return withLegacyMaintenance(s,o,(maintenanceGuard,identity,guardCodeWrite)=>{
    const update=(name,owner)=>{
      maintenanceGuard();const fresh=transaction(s);
      if(fresh.transactionId!==id)fail('ROLLBACK_TRANSACTION_CHANGED');
      lockOptions(s,fresh)[name](owner);
    };
    return withRegistryLock(s,owner=>run(options=>rollbackHeld(s,{...o,...options,rollbackOwner:owner},maintenanceGuard,identity,guardCodeWrite),owner),{
      transactionId:id,onAcquire:row=>update('onAcquire',row),onRelease:row=>update('onRelease',row)
    });
  },true,expected);
}

function rollbackInventory(s,o){
  return (o.boundaries?.inventory??inventory)({...s,excludePids:[]},{includePaseoCommand:true,unresolvedProductWriters:true});
}
function assertRollbackTargets(s,ops){
  const targets=new Set([s.settings,s.config,s.oldRuntime,s.legacyManifest,
    path.join(s.registry,'terminal-chat-runtime.json'),path.join(s.registry,'stop-request.json')].map(canonicalPath));
  for(const {file,label} of ops){
    if(typeof file!=='string'||!path.isAbsolute(file)||
      !targets.has(canonicalPath(file))&&!(label==='code'&&inside(s.install,file)))fail('ROLLBACK_OPERATION_OUTSIDE_SCOPE');
  }
}
function registryName(s,file){
  if(!inside(s.registry,file))return null;
  const name=path.relative(s.registry,file).split(path.sep).join('/');
  return name==='coordinator.lock'||name==='stop-request.json'?null:name;
}
function setRegistryHash(state,name,digest){
  if(digest===null)delete state[name];
  else state[name]=digest;
}
function assertRollbackRegistry(s,t,expected){
  const now=registryTree(s);
  const differences=[];
  for(const name of new Set([...Object.keys(expected),...Object.keys(now)])){
    const expectedSha256=Object.hasOwn(expected,name)?expected[name]:null,currentSha256=Object.hasOwn(now,name)?now[name]:null;
    if(expectedSha256!==currentSha256)differences.push({
      path:name,change:expectedSha256===null?'added':currentSha256===null?'deleted':'modified',expectedSha256,currentSha256
    });
  }
  if(!differences.length)return;
  const code='ROLLBACK_REGISTRY_UNSNAPSHOTTED';
  if(t){
    t.status='manualRequired';
    t.rollbackBlocked={code,differences};
    saveTx(s,t);
  }
  throw Object.assign(Error(code),{code,differences});
}
function inspectRollbackProgress(s,t,projection,{hashes:receipts,processExits}){
  const remaining=projection.changes.map(describeProjection);
  const journal=t.rollbackProjection;
  if(!journal)return {remaining};
  const state={...t.rollbackState}, agents={...journal.agents};
  let done=journal.done;
  if(journal.pending){
    const change=journal.changes[done];
    const actual=change.key==='bindings.json'?registryTree(s)['bindings.json']??null:projection.agents[change.key];
    if(actual===change.after)done++;
    else if(actual!==change.before)fail('STALE_ROLLBACK_PROJECTION');
  }
  for(const change of journal.changes.slice(0,done)){
    if(change.key==='bindings.json')setRegistryHash(state,change.key,change.after);
    else agents[change.key]=change.after;
  }
  if(t.rollbackUndo){
    const {name,before,after}=t.rollbackUndo;
    const actual=registryTree(s)[name]??null;
    if(actual===after)setRegistryHash(state,name,after);
    else if(actual!==before)fail('STALE_ROLLBACK_PROJECTION');
  }
  assertRollbackRegistry(s,null,state);
  if(!equal(agents,projection.agents)||!equal(receipts,journal.receipts)||!equal(processExits,journal.processExits??[])||
    !equal(remaining,journal.changes.slice(done)))fail('STALE_ROLLBACK_PROJECTION');
  return {remaining,state,done};
}
function legacyRollbackStatus(t){
  const settingsBackup=t.rollbackSettingsBackups?.at(-1);
  return {ok:true,alreadyRolledBack:true,...(settingsBackup?{settingsBackup}:{})};
}
export async function rollback(s,o={}){
  validate(s,o);
  let t;
  try{t=transaction(s);}catch(error){
    if(error.code==='MISSING_TRANSACTION'){
      const file=path.join(s.registry,'coordinator.lock');
      let lockStat;
      try{lockStat=fs.lstatSync(file,{throwIfNoEntry:false});}catch{return lockRecoveryRefused();}
      if(lockStat)lockRecoveryRefused();
    }
    throw error;
  }
  const expected=legacyTransactionIdentity(s,o,t);
  if(t.status==='rolledBack'){
    maintenanceIdentity(s,o,true,expected);
    const lock=path.join(s.evidence,'migration.lock'),raw=readMaintenanceLock(lock);
    if(raw)maintenanceRecovery(lock,raw,o);
    if(!equal(t,transaction(s)))fail('ROLLBACK_TRANSACTION_CHANGED');
    return legacyRollbackStatus(t);
  }
  return withLegacyMaintenance(s,o,(guard,identity,guardCodeWrite)=>rollbackHeld(s,o,guard,identity,guardCodeWrite),true,expected);
}
async function rollbackHeld(s,o,maintenanceGuard,identity,guardCodeWrite){
  validate(s,o);maintenanceGuard();
  const heldBytes=bytes(path.join(s.registry,'coordinator.lock'));let held={};
  if(o.rollbackOwner){
    if(!await o.rollbackOwner())fail('ROLLBACK_LEASE_LOST');
  }else{
    try{held=json(heldBytes);}catch{await recoverToolLock(s,o);}
    if(heldBytes&&(held.tool==='m6-d1'||!held.pid||!(o.boundaries?.inventory??inventory)(s).some(p=>p.kind==='coordinator'&&p.pid===held.pid)))await recoverToolLock(s,o);
  }
  const t=transaction(s);if(t.status==='rolledBack')return legacyRollbackStatus(t);
  if(t.status==='manualRequired')rollbackManualRequired(t);
  assertRollbackTargets(s,t.ops);
  let codeSource=s.source;
  if(t.recoveryCode){
    const tool=path.join(s.evidence,'recovery-code','tool');
    if(canonicalPath(import.meta.dirname)!==canonicalPath(path.join(tool,'deploy'))||
       !equal(t.recoveryCode,plannedRecoveryCode(s)))fail('RECOVERY_CODE_RUNTIME');
    codeSource=path.join(tool,'stage','terminal-chat');
  }
  const processes=rollbackInventory(s,o);
  if(processes.some(p=>o.rollbackOwner||p.kind!=='coordinator'))fail('PASEO_NOT_FULLY_EXITED');
  const io=rollbackProjectionIO(s,{noLinks,read:bytes,write:atomic});
  const launchEvidence=io.receipts(),projection=io.plan();
  const {gate,active}=await registryGate(s,codeSource,projection.settled);if(!gate.safe||active.length)fail('ROLLBACK_GATE_BLOCKED');
  const progress=inspectRollbackProgress(s,t,projection,launchEvidence);
  const reviewed=o.apply?readRecord(s,'rollback-preview'):null;
  if(reviewed)checkPreview(s,o,reviewed);
  const settingsCurrent=bytes(s.settings),remove=t.globalHooks?.mode==='remove',settingsHash=hash(settingsCurrent);
  const final=t.rollbackFinalSettings, settingsFinalized=final&&settingsHash===final.after;
  if(final&&!settingsFinalized&&settingsHash!==final.before)fail('STALE_ROLLBACK_SETTINGS');
  const pending=settingsFinalized?{...t,ops:t.ops.map((op,index)=>final.indices.includes(index)?{...op,status:'undone'}:op)}:t;
  const settingsRecovery=remove?{current:settingsCurrent,mode:'restore'}:undefined;
  const changes=reverseOps(s,pending,{settingsRecovery,strictBytes:o.strictBytes}),state=registryTree(s),currentInstall=tree(s.install);
  const suspended=settingsFinalized?null:settingsRollbackSuspension(s,t,settingsCurrent);
  const changesSettings=changes.some(c=>c.file===s.settings&&c.before!==c.after);
  let settingsBackup;
  if(remove&&settingsCurrent&&(suspended||changesSettings)){
    const registered=t.rollbackSettingsBackups?.findLast(row=>row.sha256===settingsHash);
    const timestamp=reviewed?reviewed.settingsBackup?.timestamp:registered?.timestamp??new Date().toISOString().replaceAll(':','-');
    if(!/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/.test(timestamp??''))fail('STALE_ROLLBACK_PREVIEW');
    const file=path.join(s.backup,'settings-before-rollback-'+timestamp+'.json');
    const mode=changesSettings?settingsRecovery.mode:'suspend';
    const action=mode==='replace'?'将覆盖部署后对 settings.json 的修改并恢复原字节':
      mode==='merge'?'将合并部署后对 settings.json 的修改并重写文件':
      mode==='suspend'?'将临时停用已登记的 command 钩子，随后恢复当前 settings.json':'将恢复部署前的 settings.json 原字节';
    settingsBackup={file,timestamp,sha256:settingsHash,mode,note:action+'（执行回退前会另存为 '+file+'）'};
  }
  if(!t.originalInstall)fail('TRANSACTION_INSTALL_MANIFEST_REQUIRED');
  const owned=new Set(t.ops.filter(x=>x.label==='code').map(x=>path.relative(s.install,x.file).split(path.sep).join('/')));
  const installDifferences={unownedExtras:Object.keys(currentInstall).filter(n=>!Object.hasOwn(t.originalInstall,n)&&!owned.has(n)),unownedChanges:Object.keys(t.originalInstall).filter(n=>currentInstall[n]!==t.originalInstall[n]&&!owned.has(n))};
  const {hashes:receipts,processExits}=launchEvidence;
  const exitEvidence=processExits.length?{processExits}:{};
  const projectionReview={agents:projection.agents,receipts,...exitEvidence,changes:progress.remaining};
  const p={version:1,phase:'rollback-preview',dryRun:true,specHash:fingerprint(s),maintenanceIdentity:identity,transactionHash:fingerprint(t),state,currentInstall,installDifferences,processes:processes.map(publicProcess),changes:changes.map(({bytes,...c})=>c),projection:projectionReview,privateRootRetained:true,...(settingsBackup?{settingsBackup}:{}),note:'保留当前状态，在停写且取得 owner 后投影已核对的绑定与 agent 句柄。'};
  p.reviewHash=fingerprint(p);
  if(!o.apply){maintenanceGuard();return record(s,'rollback-preview',p);}
  if(!equal(p,reviewed))fail('STALE_ROLLBACK_PREVIEW');
  if(installDifferences.unownedExtras.length||installDifferences.unownedChanges.length)fail('INSTALL_UNOWNED_CHANGES');
  requireToolIdentity(o);
  const disposeSignals=installTransactionSignals(t,()=>saveTx(s,t));try{
  if(settingsBackup){
    maintenanceGuard();if(hash(bytes(s.settings))!==settingsHash)fail('STALE_WRITE');
    t.rollbackSettingsBackups??=[];
    const registered=t.rollbackSettingsBackups.find(row=>row.file===settingsBackup.file);
    if(registered){
      if(registered.sha256!==settingsHash)fail('BACKUP_CORRUPT');
    }else{
      t.rollbackSettingsBackups.push({...settingsBackup,note:'回退前的 settings.json 原字节将另存为 '+settingsBackup.file});
      saveTx(s,t);
    }
    if(!fs.existsSync(settingsBackup.file))atomic(settingsBackup.file,settingsCurrent,null);
    if(hash(bytes(settingsBackup.file))!==settingsHash)fail('BACKUP_CORRUPT');
  }
  const suspend=async offline=>{
    maintenanceGuard();if(settingsBackup&&hash(bytes(settingsBackup.file))!==settingsHash)fail('BACKUP_CORRUPT');
    if(hash(bytes(s.settings))!==settingsHash)fail('STALE_WRITE');
    t.rollbackStarted=true;
    if(offline||remove)t.status='interrupted';
    saveTx(s,t);
    return suspended&&hash(suspended)!==settingsHash?await writeOp(s,t,'rollback-suspend-hooks',s.settings,suspended,null,settingsHash):null;
  };
  const stopping=processes.length>0;
  const earlySuspension=stopping?await suspend(false):null;
  maintenanceGuard();const stopRequest=stopping?await stopCoordinator(s,o,reviewed.processes,t,state,'rollback'):undefined;
  const restore=async owner=>{
    maintenanceGuard();const assertStopped=()=>{if(rollbackInventory(s,o).length)fail('PASEO_NOT_FULLY_EXITED');};
    if(!await owner())fail('ROLLBACK_LEASE_LOST');
    assertStopped();
    const stoppedState=registryAfterStop(s,t,state,stopRequest);
    assertRollbackRegistry(s,null,stoppedState);
    const locked=io.plan();
    if(!equal(locked.agents,projection.agents)||!equal(locked.changes.map(describeProjection),progress.remaining)||
      !equal(io.receipts(),launchEvidence))fail('STALE_ROLLBACK_PROJECTION');
    const suspension=stopping?earlySuspension:await suspend(true);
    t.status='interrupted';
    if(stopRequest){atomic(stopRequest.file,load(s,stopRequest.before),stopRequest.after);stopRequest.status='undone';saveTx(s,t);}
    if(!t.rollbackProjection){
      copySnapshot(s,t,'rollbackRegistry',stoppedState);
      t.rollbackProjection={...projectionReview,done:0,pending:false};
    }
    const journal=t.rollbackProjection;
    t.rollbackState=progress.state??{...stoppedState};
    journal.done=progress.done??0;
    journal.pending=false;
    delete t.rollbackUndo;
    t.rollbackOfflineVerifiedAt=new Date().toISOString();
    saveTx(s,t);
    for(const [index,change] of locked.changes.entries()){
      maintenanceGuard();assertRollbackRegistry(s,t,t.rollbackState);
      if(!equal(io.receipts(),launchEvidence))fail('STALE_ROLLBACK_PROJECTION');
      const reviewedChange=progress.remaining[index];
      journal.pending=true;saveTx(s,t);
      await io.apply(change,reviewedChange,owner,assertStopped);
      if(reviewedChange.key==='bindings.json')setRegistryHash(t.rollbackState,reviewedChange.key,reviewedChange.after);
      journal.done++;journal.pending=false;saveTx(s,t);
    }
    const verified=io.plan();
    const verifiedLaunchEvidence=io.receipts();
    if(verified.changes.length||!equal(verifiedLaunchEvidence,launchEvidence))fail('ROLLBACK_PROJECTION_READBACK');
    inspectRollbackProgress(s,t,verified,verifiedLaunchEvidence);
    const settingsChanges=changes.filter(c=>c.file===s.settings);
    maintenanceGuard();
    const nonSettings=changes.filter(c=>c.file!==s.settings);
    const knownRc=t.recoveryCode??null;
    for(const c of nonSettings){
      const isCode=t.ops[c.index].label==='code';
      if(isCode)guardCodeWrite(knownRc);
      else maintenanceGuard();
      if(!await owner())fail('LEASE_LOST');
      const name=registryName(s,c.file);
      if(name!==null){
        t.rollbackUndo={name,before:c.before,after:c.after};
        saveTx(s,t);
      }
      atomic(c.file,c.bytes,c.before);
      if(name!==null)setRegistryHash(t.rollbackState,name,c.after);
      delete t.rollbackUndo;
      t.ops[c.index].status='undone';
      saveTx(s,t,{compact:isCode});
    }
    if(!await owner())fail('ROLLBACK_LEASE_LOST');
    assertStopped();
    assertRollbackRegistry(s,t,t.rollbackState);
    if(!equal(tree(s.install),t.originalInstall))fail('INSTALL_ROLLBACK_MISMATCH');
    inspectRollbackProgress(s,t,io.plan(),io.receipts());
    maintenanceGuard();if(!settingsFinalized){
      const finalSettings=settingsChanges.at(-1),before=suspension?.after??settingsHash;
      const result=finalSettings?finalSettings.bytes:settingsCurrent,after=hash(result);
      const indices=settingsChanges.map(({index})=>index);
      if(suspension)indices.push(t.ops.indexOf(suspension));
      t.rollbackFinalSettings={before,after,indices};saveTx(s,t);
      if(after!==before)atomic(s.settings,result,before);
      else if(hash(bytes(s.settings))!==before)fail('STALE_WRITE');
    }else if(hash(bytes(s.settings))!==settingsHash)fail('STALE_WRITE');
    for(const index of t.rollbackFinalSettings.indices)t.ops[index].status='undone';
    for(const child of t.renewals??[])child.status='rolledBack';t.status='rolledBack';saveTx(s,t);
  };
  if(o.rollbackOwner)await restore(o.rollbackOwner);
  else await withRegistryLock(s,restore,lockOptions(s,t,maintenanceGuard));
  maintenanceGuard();const lastSettingsBackup=t.rollbackSettingsBackups?.at(-1);
  return record(s,'rollback',{ok:true,restoredOperations:changes.length,privateRootRetained:true,projectedFiles:t.rollbackProjection.done,...exitEvidence,
    ...(lastSettingsBackup?{settingsBackup:lastSettingsBackup}:{})});
  }finally{disposeSignals();}
}
export function onlineLogReady(text,pid,createdAt,expectedVersion){
  const from=Date.parse(createdAt);if(!Number.isFinite(from))return false;
  let rows;try{rows=text.split('\n').filter(line=>line.trim()).map(line=>JSON.parse(line));}catch{return false;}
  rows=rows.filter(row=>row.pid===pid&&Date.parse(row.at)>=from);
  const version=rows.filter(row=>/^vendor-version-/.test(row.event??'')).at(-1);
  if(version?.event!=='vendor-version-match'||version.decision!=='AVAILABLE')return false;
  return expectedVersion?version.vendor===expectedVersion:listReviewedVersions().includes(version.vendor);
}
export function ownedConfigMatches(expected,current){
  const a=expected.agents?.providers?.['terminal-claude'],b=current.agents?.providers?.['terminal-claude'];
  const keys=v=>({command:v?.command,env:v?.env,extends:v?.extends,options:v?.options});
  return equal(keys(a),keys(b))&&current.pluginsEnabled===expected.pluginsEnabled&&equal(current.plugins?.['terminal-claude-provider'],expected.plugins?.['terminal-claude-provider']);
}
export function ownedSettingsMatches(expected,current){
  const collect=settings=>{
    const result=[];
    for(const event of commandEvents){
      const groups=settings.hooks?.[event]??[];if(!Array.isArray(groups))return null;
      for(const group of groups){if(!Array.isArray(group.hooks))return null;const {hooks,...scope}=group;
        for(const hook of hooks)if(hook.type==='command'&&hook.command?.includes('--terminal-chat-owned-v1'))result.push({event,scope,hook});
      }
    }return result;
  };
  const a=collect(expected),b=collect(current);if(!a||!b||a.length!==b.length)return false;
  for(const row of a){const i=b.findIndex(v=>equal(v,row));if(i<0)return false;b.splice(i,1);}return true;
}
export async function verify(s,o={}){
  validate(s,o);const t=transaction(s),reviewed=readRecord(s,'preview');
  checkPreview(s,{reviewHash:t.reviewHash},reviewed);
  if(!reviewed.maintenanceIdentity||!equal(t.maintenanceIdentity,reviewed.maintenanceIdentity))fail('REVIEWED_IDENTITY_REQUIRED');
  return withLegacyMaintenance(s,o,guard=>verifyHeld(s,o,guard),false,reviewed.maintenanceIdentity);
}
async function verifyHeld(s,o,maintenanceGuard){
  validate(s,o);maintenanceGuard();const t=transaction(s);if(t.status!=='applied')fail('APPLY_NOT_COMPLETE');
  if(t.renewals?.some(c=>['prepared','interrupted'].includes(c.status)))fail('TLS_RENEWAL_INCOMPLETE');
  const p=readRecord(s,'preview');checkPreview(s,{reviewHash:t.reviewHash},p);
  const approved=approvedInstall(s,p);
  if(!equal(t.installed,approved)||!equal(tree(s.install),approved))fail('INSTALLED_TREE_CHANGED');
  // Every final application file is checked; settings has two operations.
  const last=new Map(t.ops.filter(op=>op.status!=='undone').map(op=>[op.file,op]));for(const op of last.values()){
    if(o.online&&op.file===s.config){if(!ownedConfigMatches(json(load(s,op.after)),json(bytes(op.file))))fail('VERIFY_OWNED_CONFIG_CHANGED');}
    else if(o.online&&op.file===s.settings){if(!ownedSettingsMatches(json(load(s,op.after)),json(bytes(op.file))))fail('VERIFY_OWNED_SETTINGS_CHANGED');}
    else if(hash(bytes(op.file))!==op.after)fail('VERIFY_FILE_CHANGED');
  }
  const cli=cliCheck(s,o);const runtime=json(bytes(path.join(s.registry,'terminal-chat-runtime.json')));
  if(t.globalHooks?.mode==='remove'){
    const hooks=globalHookPlan(s,json(bytes(s.settings)),runtime);if(hooks.state!=='absent')fail('VERIFY_GLOBAL_HOOKS_PRESENT');await assertPrivateHookSettings(s,runtime);
  }  const observed=(o.boundaries?.inventory??inventory)(s),lock=json(bytes(path.join(s.registry,'coordinator.lock')));
  if(o.online){
    const coordinator=observed.find(p=>p.kind==='coordinator'&&p.pid===lock.pid);if(!coordinator||t.coordinatorBefore?.createdAt===coordinator.createdAt||Date.parse(coordinator.createdAt)<=Date.parse(t.appliedAt))fail('NEW_COORDINATOR_REQUIRED');
    if(lock.directMcpReady!==true)fail('DIRECT_MCP_COORDINATOR_NOT_READY');
    const log=bytes(path.join(s.registry,'terminal-chat-coordinator-'+lock.pid+'.ndjson'))?.toString('utf8')??'';
    if(!onlineLogReady(log,lock.pid,coordinator.createdAt,cli.admissionPin.cliVersion))fail('ONLINE_LOG_EVIDENCE_MISSING');
  }else{if(observed.length||lock.pid)fail('OFFLINE_VERIFY_REQUIRES_QUIESCENCE');}
  const result={ok:true,onlineVerified:!!o.online,daemonMcp:daemonMcp(s),installedFiles:Object.keys(approved).length,coordinatorEnv:t.coordinatorEnv};
  if(t.globalHooks?.mode==='remove'){
    const removed=t.globalHooks.removed??(t.globalHooks.entries??[]).filter(entry=>entry.present).length;
    result.globalHooks={mode:'remove',removed,hookPort:runtime.hookPort,privateHookSettings:true,...(removed===0?{note:'全局钩子本来就不存在，本周期移除 0 条'}:{})};
  }
  maintenanceGuard();return record(s,'verify',result);
}

// An independent cycle: its backup/evidence must not be reused for deployment.
function ctProcesses(s,o){
  if(s.excludePids?.length)fail('CT_PROCESS_EXCLUSIONS_FORBIDDEN');
  const rows=(o.boundaries?.inventory??inventory)(s);
  if(rows.some(p=>p.kind!=='coordinator'))fail('PASEO_NOT_FULLY_EXITED');
  if(rows.length>1)fail('MULTIPLE_COORDINATORS');
  const lockFile=path.join(s.registry,'coordinator.lock'),lock=json(bytes(lockFile));
  for(const p of rows){
    if(!Number.isSafeInteger(p.pid)||!Number.isFinite(Date.parse(p.createdAt))||typeof p.command!=='string'||!p.command.trim())fail('CT_COORDINATOR_IDENTITY');
    const id=(o.boundaries?.processIdentity??processIdentity)(p.pid);
    if(!id||id.createdAt!==p.createdAt||id.commandSha256!==sha(p.command)||id.pid!==p.pid)fail('CT_COORDINATOR_IDENTITY');
    if(lock.pid!==p.pid||typeof lock.token!=='string'||!lock.token)fail('COORDINATOR_LOCK_MISMATCH');
  }
  if(!rows.length&&bytes(lockFile))fail('UNVERIFIED_COORDINATOR_LOCK');
  return rows.map(publicProcess);
}
function ctFileFailure(code,file){throw Object.assign(Error(code),{code,file});}
function ctDeploymentTargets(s){
  return {version:1,install:fingerprint(tree(s.install)),settings:hash(bytes(s.settings)),config:hash(bytes(s.config)),oldRuntime:hash(bytes(s.oldRuntime)),legacyManifest:hash(bytes(s.legacyManifest)),registryRuntimeExists:fs.existsSync(path.join(s.registry,'terminal-chat-runtime.json'))};
}
function ctRollbackOrder(s,baseline){
  const refuse=cause=>Object.assign(Error('CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED',{cause}),{code:'CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED',next:'先按部署轮次 rollback 回退'});
  if(fs.existsSync(path.join(s.registry,'terminal-chat-runtime.json')))throw refuse();
  // The early check has no journal yet; all restoration checks require its baseline.
  if(baseline!==undefined){
    if(!baseline||baseline.version!==1)throw refuse();
    let current;try{current=ctDeploymentTargets(s);}catch(cause){throw refuse(cause);}
    if(!equal(current,baseline))throw refuse();
  }
}
function ctPlan(s,o,identity){
  const processes=ctProcesses(s,o),registry=registryTree(s),records=[];
  const agentsRoot=path.join(s.home,'.paseo','agents'),agents=fs.existsSync(agentsRoot)?tree(agentsRoot):{};
  for(const name of Object.keys(registry).filter(n=>n.endsWith('.json'))){
    let b;try{b=json(bytes(path.join(s.registry,name)));}catch{ctFileFailure('CT_RECORD_INVALID',name);}
    if(b?.state!=='close-timeout')continue;
    if(typeof b.acpSessionId!=='string'||! /^[a-zA-Z0-9-]+$/.test(b.acpSessionId)||name!=='managed/'+b.acpSessionId+'.json'||typeof b.agentId!=='string'||! /^[a-zA-Z0-9-]+$/.test(b.agentId))ctFileFailure('CT_RECORD_INVALID',name);
    const matches=Object.keys(agents).filter(n=>path.posix.basename(n)===b.agentId+'.json');
    if(!matches.length)ctFileFailure('CT_AGENT_NOT_FOUND',name);if(matches.length!==1)ctFileFailure('CT_AGENT_AMBIGUOUS',name);
    let agent;try{agent=json(bytes(path.join(agentsRoot,matches[0])));}catch{ctFileFailure('CT_AGENT_INVALID',name);}
    if(agent.id!==b.agentId)ctFileFailure('CT_AGENT_INVALID',name);
    if(typeof agent.archivedAt!=='string'||!agent.archivedAt.trim())ctFileFailure('CT_AGENT_NOT_ARCHIVED',name);
    records.push({acpSessionId:b.acpSessionId,title:b.title??null,agentId:b.agentId,archivedAt:agent.archivedAt,beforeState:b.state,afterState:'archived',file:name,sha256:registry[name],agentFile:matches[0],agentSha256:agents[matches[0]]});
  }
  if(!records.length)fail('CT_NOT_FOUND');
  const p={phase:'resolve-close-timeout-preview',dryRun:true,specHash:fingerprint(s),namesHash:fingerprint(o.existingServerNames??[]),maintenanceIdentity:identity,deploymentBaseline:ctDeploymentTargets(s),registry,processes,records};p.reviewHash=fingerprint(p);return p;
}
export async function resolveCloseTimeout(s,o={}){
  validate(s,o);checkLegacyCandidate(s,o);
  let expected=null;
  if(o.apply){
    const reviewed=readRecord(s,'resolve-close-timeout-preview');checkPreview(s,o,reviewed);
    if(!reviewed.maintenanceIdentity)fail('REVIEWED_IDENTITY_REQUIRED');
    expected=reviewed.maintenanceIdentity;
  }
  return withLegacyMaintenance(s,o,(guard,identity)=>resolveCloseTimeoutHeld(s,o,guard,identity),false,expected);
}
async function resolveCloseTimeoutHeld(s,o,maintenanceGuard,identity){
  validate(s,o);maintenanceGuard();checkLegacyCandidate(s,o);const p=ctPlan(s,o,identity);
  if(!o.apply){maintenanceGuard();return record(s,'resolve-close-timeout-preview',p);}
  const reviewed=readRecord(s,'resolve-close-timeout-preview');checkPreview(s,o,reviewed);
  if(!reviewed.maintenanceIdentity)fail('REVIEWED_IDENTITY_REQUIRED');
  maintenanceIdentity(s,o,false,reviewed.maintenanceIdentity);
  if(!equal(p,reviewed))fail('CT_STALE_PREVIEW');
  if(fs.existsSync(s.backup)||bytes(path.join(s.evidence,'transaction.json')))fail('FRESH_BACKUP_REQUIRED');
  requireToolIdentity(o);maintenanceGuard();protect(s.backup);
  const t={version:1,phase:'resolve-close-timeout',transactionId:randomUUID(),specHash:fingerprint(s),reviewHash:p.reviewHash,maintenanceIdentity:identity,deploymentBaseline:p.deploymentBaseline,status:'prepared',ops:[]};saveTx(s,t);
  const dispose=installTransactionSignals(t,()=>{t.status='interrupted';saveTx(s,t);});
  try{
    maintenanceGuard();const stopped=await stopCoordinator(s,o,p.processes,t,p.registry,'resolve-close-timeout');
    await withRegistryLock(s,async owner=>{
      const expected=registryAfterStop(s,t,p.registry,stopped);
      const guard=async()=>{maintenanceGuard();if(!(await owner()))fail('LEASE_LOST');if((o.boundaries?.inventory??inventory)(s).length)fail('PROCESS_REAPPEARED');if(!equal(registryTree(s),expected))fail('CT_STALE_PREVIEW');
        for(const r of p.records)if(hash(bytes(path.join(s.home,'.paseo/agents',r.agentFile)))!==r.agentSha256)fail('CT_STALE_PREVIEW');
        if(!equal(ctDeploymentTargets(s),p.deploymentBaseline))fail('CT_STALE_PREVIEW');};
      const write=async(file,data)=>{await guard();const op=await writeOp(s,t,'resolve-close-timeout',file,data,owner);const rel=path.relative(s.registry,file).split(path.sep).join('/');if(op.after===null)delete expected[rel];else expected[rel]=op.after;};
      await guard();
      for(const r of p.records){
        const file=path.join(s.registry,r.file),b=json(bytes(file)),intentFile=path.join(s.registry,'intents',b.acpSessionId+'.json'),intent=json(bytes(intentFile));
        if(bytes(intentFile)&&(intent.acpSessionId!==b.acpSessionId||intent.agentId!==b.agentId))ctFileFailure('CT_INTENT_IDENTITY','intents/'+b.acpSessionId+'.json');
        // managed-owner stop(no terminal), scheduleStop finalize, recoverStops.
        b.state='archived';b.nativeArchived=true;b.terminalAt=new Date().toISOString();b.notice=null;b.error=null;delete b.stopFailure;delete b.recoveryStart;
        if(b.recoveryRestart?.status==='pending'){b.recoveryRestart.status='failed';b.recoveryRestart.error='Recovery startup interrupted by stop';}
        if(intent.activateRequest!==undefined)b.lastActivation=intent.activateRequest;
        if(b.mcpAvailability?.source==='native-mcp-control')delete b.mcpAvailability;
        const bf=path.join(s.registry,'bindings.json'),bindings=json(bytes(bf));let changed=false;
        for(const v of Object.values(bindings.bindings??{}))if(v.managed&&(v.agentId===b.agentId||v.runId===b.runId)&&!v.archived){v.archived=true;v.archivedAt=b.terminalAt;changed=true;}
        if(changed)await write(bf,encode(bindings));
        // Preserve every removed interaction/notification byte for rollback.
        if(b.runId){if(!/^[a-zA-Z0-9-]+$/.test(b.runId))ctFileFailure('CT_RUN_ID_INVALID',r.file);for(const sub of ['interactions','notifications']){const dir=path.join(s.registry,sub,b.runId);if(fs.existsSync(dir))for(const f of Object.keys(tree(dir)))await write(path.join(dir,f),null);}}
        await write(file,encode(b));
        if(bytes(intentFile)){await write(path.join(s.registry,'intents-done',b.acpSessionId+'.json'),bytes(intentFile));await write(intentFile,null);}
      }
      await guard();t.status='resolved';saveTx(s,t);
    },lockOptions(s,t));
    return record(s,'resolve-close-timeout',{ok:true,records:p.records,next:'使用新的 backup/evidence 轮次运行 preflight；回退使用本轮 rollback-close-timeout。'});
  }catch(e){t.status='interrupted';t.errorCode=e.code??'CT_RESOLVE_FAILED';saveTx(s,t);throw e;}finally{dispose();}
}
export async function rollbackCloseTimeout(s,o={}){
  validate(s,o);const prior=transaction(s);
  if(prior.phase==='resolve-close-timeout'&&!prior.maintenanceIdentity)fail('REVIEWED_IDENTITY_REQUIRED');
  return withLegacyMaintenance(s,o,(guard,identity)=>rollbackCloseTimeoutHeld(s,o,guard,identity),false,prior.maintenanceIdentity??null);
}
async function rollbackCloseTimeoutHeld(s,o,maintenanceGuard,identity){
  validate(s,o);maintenanceGuard();ctRollbackOrder(s);let t=transaction(s);
  if(!t.maintenanceIdentity)fail('REVIEWED_IDENTITY_REQUIRED');
  maintenanceIdentity(s,o,false,t.maintenanceIdentity);
  if(await recoverToolLock(s,o))t=transaction(s);
  if(t.phase!=='resolve-close-timeout'||!['resolved','interrupted'].includes(t.status))fail('CT_TRANSACTION_REQUIRED');
  ctRollbackOrder(s,t.deploymentBaseline??null);
  if(ctProcesses(s,o).length)fail('CT_ROLLBACK_REQUIRES_QUIESCENCE');
  const changes=[],virtual=new Map();
  for(let i=t.ops.length-1;i>=0;i--){const op=t.ops[i];if(op.status==='undone')continue;const current=virtual.has(op.file)?virtual.get(op.file):hash(bytes(op.file));if(current===op.before&&op.status==='prepared')continue;if(current!==op.after)ctFileFailure('CT_ROLLBACK_CONFLICT',path.relative(s.registry,op.file).split(path.sep).join('/'));changes.push({index:i,file:op.file,before:op.after,after:op.before});virtual.set(op.file,op.before);}
  const p={phase:'rollback-close-timeout-preview',dryRun:true,specHash:fingerprint(s),maintenanceIdentity:identity,transactionHash:fingerprint(t),registry:registryTree(s),changes};p.reviewHash=fingerprint(p);
  if(!o.apply){maintenanceGuard();return record(s,'rollback-close-timeout-preview',p);}
  const reviewed=readRecord(s,'rollback-close-timeout-preview');checkPreview(s,o,reviewed);if(!equal(p,reviewed))fail('CT_STALE_PREVIEW');requireToolIdentity(o);
  maintenanceGuard();await withRegistryLock(s,async owner=>{
    maintenanceGuard();ctRollbackOrder(s,t.deploymentBaseline??null);
    if((o.boundaries?.inventory??inventory)(s).length||!equal(registryTree(s),p.registry))fail('CT_STALE_PREVIEW');
    for(const c of changes){maintenanceGuard();if(!(await owner()))fail('LEASE_LOST');if((o.boundaries?.inventory??inventory)(s).length)fail('PROCESS_REAPPEARED');ctRollbackOrder(s,t.deploymentBaseline??null);atomic(c.file,load(s,c.after),c.before);t.ops[c.index].status='undone';saveTx(s,t);}
    maintenanceGuard();t.status='rolledBack';saveTx(s,t);
  },lockOptions(s,t,maintenanceGuard));
  maintenanceGuard();return record(s,'rollback-close-timeout',{ok:true});
}
