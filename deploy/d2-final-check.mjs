// Read-only final audit of the marked D2 root; writes only its audit record.
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {root,environment} from './d2-harness.mjs';
import {tree} from './engine.mjs';
import * as p from './platform.mjs';
const read=n=>JSON.parse(fs.readFileSync(path.join(root,n),'utf8'));
if(read('.d2-owner').root!==root||fs.lstatSync(root).isSymbolicLink())throw Error('ROOT_IDENTITY_REQUIRED');
const env=environment();for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,env);
const s=read('spec.json'),t=read('evidence/cycle-04/transaction.json'),config=JSON.parse(fs.readFileSync(s.config,'utf8'));
const rows=p.ps(`@{rows=@(Get-CimInstance Win32_Process|ForEach-Object{@{pid=[int]$_.ProcessId;createdAt=$_.CreationDate.ToUniversalTime().ToString('o');command=$_.CommandLine;exe=$_.ExecutablePath}})}|ConvertTo-Json -Depth 4`).rows;
const owned=rows.filter(r=>r.pid!==process.pid&&(r.command??'').replaceAll('/','\\').toLowerCase().includes(root.toLowerCase()));
const credentials=['.credentials.json','.device-keys.json'].filter(n=>fs.existsSync(path.join(root,'home/.claude',n)));
const journals=[],locks=[];
function walk(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,e.name);if(e.isDirectory())walk(f);else if(e.name==='transaction.json'&&path.basename(dir)==='evidence'){const v=JSON.parse(fs.readFileSync(f,'utf8'));journals.push({file:f,status:v.status});}else if(e.name==='coordinator.lock')locks.push(f);}}
walk(path.join(root,'scenarios'));
const cycleStatuses=[1,2,3,4].map(i=>({cycle:i,status:read(`evidence/cycle-0${i}/transaction.json`).status}));
const stat=fs.statSync(s.registry,{bigint:true}),first=f=>t.ops.find(op=>op.file===f),saved=op=>fs.readFileSync(path.join(s.backup,'objects',op.before+'.bin'));
const check={at:new Date().toISOString(),root,modelTurns:0,remainingOwnedProcesses:owned.map(r=>({pid:r.pid,createdAt:r.createdAt,commandSha256:p.sha(r.command)})),ownedPortListeners:[...Object.values(read('ports.json')),58565].filter(port=>p.ports().listening.includes(port)),installRestored:equal(tree(s.install),read('original-install.json')),oldRuntimeOriginalBytesRestored:fs.readFileSync(s.oldRuntime).equals(saved(first(s.oldRuntime))),settingsOriginalBytesRestored:fs.readFileSync(s.settings).equals(saved(first(s.settings))),manifestOriginalBytesRestored:fs.readFileSync(s.legacyManifest).equals(saved(first(s.legacyManifest))),legacyProviderRestored:equal(config.agents.providers['terminal-claude'],read('full-legacy-envelope.json').provider),newRuntimeAbsent:!fs.existsSync(path.join(s.registry,'terminal-chat-runtime.json')),mainCoordinatorLockAbsent:!fs.existsSync(path.join(s.registry,'coordinator.lock')),scenarioLocks:locks,scenarioJournals:journals,cycles:cycleStatuses,claudeCredentialFilesFound:credentials,windowsCredentialEnumerationPerformed:false,realClaudeProcessExecuted:false,registryIdentity:{dev:stat.dev.toString(),ino:stat.ino.toString()},privateRootRetained:true};
check.acl=p.ps(`$a=Get-Acl -LiteralPath $v.root;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$rules=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]));@{protected=$a.AreAccessRulesProtected;currentUserOwner=($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $sid);singleCurrentUserFullControl=($rules.Count -eq 1 -and $rules[0].IdentityReference.Value -eq $sid -and [int]$rules[0].FileSystemRights -eq 2032127 -and !$rules[0].IsInherited)}|ConvertTo-Json`,{root});
check.ok=!owned.length&&!check.ownedPortListeners.length&&!credentials.length&&!locks.length&&journals.every(j=>['rolledBack','complete'].includes(j.status))&&cycleStatuses.every(c=>c.status==='rolledBack')&&['installRestored','oldRuntimeOriginalBytesRestored','settingsOriginalBytesRestored','manifestOriginalBytesRestored','legacyProviderRestored','newRuntimeAbsent','mainCoordinatorLockAbsent'].every(k=>check[k])&&Object.values(check.acl).every(v=>v===true);
fs.writeFileSync(path.join(root,'final-check.json'),JSON.stringify(check,null,2)+'\n');console.log(JSON.stringify(check));if(!check.ok)process.exitCode=1;
