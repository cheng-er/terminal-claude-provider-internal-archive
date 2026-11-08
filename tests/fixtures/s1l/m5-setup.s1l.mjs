// S1-L supplement 1: migrated copy of tests/r3/m5-setup.mjs (original untouched).
// Only changes: claudeArgs:[script] -> claudeProgramArgs:[script]; output root,
// SUT and fake root are parameters so the copy never writes into tests/r3 or
// paseo-home-r4. Usage: node m5-setup.s1l.mjs <outDir> <sutTerminalChat> <fakeRoot>
import fs from 'node:fs';import path from 'node:path';
const [outDir,sut,fakeRoot]=process.argv.slice(2);
if(![outDir,sut,fakeRoot].every(p=>p&&path.isAbsolute(p)))throw Error('absolute outDir, SUT and fakeRoot required');
const root=path.resolve(import.meta.dirname,'../../..'),registry=path.join(outDir,'sol-registry'),runtime=path.join(registry,'terminal-chat-runtime.json');
fs.mkdirSync(registry,{recursive:true});fs.mkdirSync(path.join(outDir,'paseo-home-r4'),{recursive:true});
fs.writeFileSync(runtime,JSON.stringify({managedEnabled:true,hiddenTerminal:true,registry,url:'ws://127.0.0.1:6960/ws',claudePath:process.execPath,claudeProgramArgs:[path.join(root,'tests/r3/fake-claude.mjs')],launcherEnv:{M5_FAKE_ROOT:fakeRoot,M5_FAKE_HOOK_URL:'http://127.0.0.1:18460'}},null,2));
fs.writeFileSync(path.join(outDir,'paseo-home-r4/config.json'),JSON.stringify({pluginsEnabled:false,plugins:{},daemon:{usage:{enabled:false},listen:'127.0.0.1:6960',relay:{enabled:false},cors:{allowedOrigins:['http://127.0.0.1:18460']}},agents:{providers:{claude:{enabled:false},'terminal-claude':{extends:'acp',label:'终端 Claude',command:[process.execPath,path.join(sut,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:runtime,TERMINAL_CHAT_REGISTRY:registry,TERMINAL_CHAT_DAEMON_URL:'ws://127.0.0.1:6960/ws',TERMINAL_CHAT_LOG_DIR:registry,TERMINAL_CHAT_PASEO_CONFIG:path.join(outDir,'paseo-home-r4/config.json')},options:{supportsMcpServers:false}}}},features:{dictation:{enabled:false},voiceMode:{enabled:false}}},null,2));
console.log(JSON.stringify({runtime,registry}));
