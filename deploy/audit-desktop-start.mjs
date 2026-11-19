// Read only: extract the installed desktop -> supervisor -> worker argv chain.
import fs from 'node:fs';
import path from 'node:path';
import {sha,assertOpenSsl,OPENSSL} from './platform.mjs';
import {spawnSync} from 'node:child_process';
import {readAsarFile} from '../stage/terminal-chat/managed-contract.mjs';
const out=process.argv[2];if(!out||!path.isAbsolute(out))throw Error('Explicit absolute evidence path required');
const asar='C:/Program Files/Paseo/resources/app.asar';
const files=[['dist/daemon/daemon-manager.js',[[226,242]]],['dist/daemon/runtime-paths.js',[[26,39],[69,87]]],['dist/daemon/node-entrypoint-launcher.js',[[13,36]]],['node_modules/@getpaseo/server/dist/server/server/daemon-instance.js',[[160,185]]],['node_modules/@getpaseo/server/dist/scripts/supervisor-entrypoint.js',[[13,29],[118,141]]],['node_modules/@getpaseo/server/dist/scripts/supervisor.js',[]]];
const evidence=files.map(([file,ranges])=>{const b=readAsarFile(asar,file),text=b.toString(),lines=text.split('\n');return {file,sha256:sha(b),disableFlagOccurrences:(text.match(/--no-mcp|--no-inject-mcp/g)??[]).length,excerpts:ranges.map(([from,to])=>({from,to,text:lines.slice(from-1,to).join('\n')}))};});
if(evidence.some(e=>e.disableFlagOccurrences))throw Error('NEEDS_CONTEXT_DESKTOP_MCP_FLAGS');
assertOpenSsl();const support={};for(const verb of ['req','x509']){const h=spawnSync(OPENSSL,[verb,'-help'],{encoding:'utf8',windowsHide:true});const text=h.stdout+h.stderr;support[verb]={notBefore:text.includes('-not_before'),notAfter:text.includes('-not_after')};if(!support[verb].notBefore||!support[verb].notAfter)throw Error('NEEDS_CONTEXT_OPENSSL_VALIDITY_UNSUPPORTED');}
fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,JSON.stringify({readOnly:true,version:JSON.parse(readAsarFile(asar,'package.json')).version,desktopAddsMcpDisableFlags:false,conclusion:'Desktop start uses args: []; launch and supervisor forward argv without MCP-disable flags. Persisted enabled/inject settings remain effective.',opensslSupport:support,evidence},null,2)+'\n');console.log(JSON.stringify({desktopAddsMcpDisableFlags:false,opensslSupport:support}));
