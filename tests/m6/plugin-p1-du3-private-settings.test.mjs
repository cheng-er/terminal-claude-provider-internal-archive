import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import * as hookSettingsModule from '../../stage/terminal-chat/hook-settings.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';

const {hookSettings} = hookSettingsModule;
const hookSettingsFile = path.resolve(import.meta.dirname, '../../stage/terminal-chat/hook-settings.mjs');
const launcherFile = path.resolve(import.meta.dirname, '../../stage/terminal-chat/managed-launcher.mjs');
const sessionId = 'terminal-du3-settings';
const agentId = 'du3-agent';
const withoutHooks = ({hooks, ...settings}) => settings;

async function setup(context) {
  const base = path.resolve(process.env.PLUGIN_P1_TEST_ROOT ?? path.join(import.meta.dirname, '../../../runs/t3a/fixtures'));
  await fs.mkdir(base, {recursive: true});
  const folder = await fs.mkdtemp(path.join(base, 'du3-settings-'));
  return {folder, root: path.join(folder, 'private'), directory: path.join(folder, 'registry')};
}

async function until(label, read) {
  const deadline = Date.now() + 15000;
  do {
    const result = await read();
    if (result) return result;
    await pause(25);
  } while (Date.now() < deadline);
  assert.fail(label);
}

async function launchThroughOwner(context, ports) {
  const {ManagedOwner, managedPath} = await import('../../stage/terminal-chat/managed-owner.mjs');
  const {prepareDirectOpen} = await import('../../stage/terminal-chat/direct-mcp.mjs');
  const {folder, root, directory} = await setup(context);
  const cwd = import.meta.dirname, workspaceId = 'du3-workspace';
  const dummy = path.join(folder, 'fake-claude.mjs'), argvFile = path.join(folder, 'argv.json'), stop = path.join(folder, 'stop');
  await fs.writeFile(dummy, `import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(argvFile + '.tmp')},JSON.stringify(process.argv.slice(1)));
fs.renameSync(${JSON.stringify(argvFile + '.tmp')},${JSON.stringify(argvFile)});
const timer=setInterval(()=>{
 if(fs.existsSync(${JSON.stringify(stop)})){
  clearInterval(timer);
  process.exitCode=17;
 }
},20);
`);
  for (const name of ['managed', 'intents', 'launch']) await fs.mkdir(path.join(directory, name), {recursive: true});
  const runtimeFile = path.join(directory, 'terminal-chat-runtime.json');
  const runtime = {managedEnabled: true, hiddenTerminal: true, nativeMcpPrivateRoot: root, registry: directory, runtimeFile,
    url: 'ws://127.0.0.1:31741/ws', claudePath: process.execPath, claudeArgs: [dummy], paseoCli: {program: process.execPath}, ...ports};
  await fs.writeFile(runtimeFile, JSON.stringify(runtime));
  const ref = prepareDirectOpen(root, sessionId, {url: 'http://127.0.0.1:31741/mcp/agents?callerAgentId=' + agentId, headers: {authorization: randomUUID()}});
  const binding = {agentId, acpSessionId: sessionId, state: 'new', epoch: 0, cwd, workspaceId, title: 'du3', pendingOptions: defaults()};
  const daemonEnv = {PASEO_AGENT_ID: agentId, PASEO_WORKSPACE_ID: workspaceId, PASEO_AGENT_CWD: cwd};
  await fs.writeFile(path.join(directory, 'intents', sessionId + '.json'), JSON.stringify({...binding, activateRequest: randomUUID(), daemonEnv, directMcp: ref}));
  const file = managedPath(directory, sessionId);
  await fs.writeFile(file, JSON.stringify(binding));
  const terminals = [];
  const client = {
    createWorkspace: async () => ({workspace: {id: 'du3-background'}}),
    createTerminal: async (terminalCwd, name, _input, options) => { terminals.push({cwd: terminalCwd, name, ...options}); return {terminal: {id: 'du3-terminal'}}; },
    renameTerminal: async () => ({}),
  };
  const owner = new ManagedOwner({directory, runtime, log: () => {}});
  await owner.start(client, binding, file, {directMcp: ref});
  assert.equal(terminals.length, 1);
  const [terminal] = terminals;
  const started = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(started.state, 'starting');
  const jobFile = path.join(directory, 'launch', started.runId + '.json');
  assert.deepEqual(terminal.args, [launcherFile, jobFile]);
  const job = JSON.parse(await fs.readFile(jobFile, 'utf8'));
  const isolated = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'PATH'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
  const launcher = spawn(terminal.command, terminal.args, {cwd: terminal.cwd, windowsHide: true, stdio: 'ignore',
    env: {...isolated, HOME: folder, USERPROFILE: folder, PASEO_TERMINAL_ID: 'du3-terminal', PASEO_WORKSPACE_ID: terminal.workspaceId}});
  const closed = once(launcher, 'close');
  context.after(async () => {
    await fs.writeFile(stop, '');
    if (launcher.exitCode === null && launcher.signalCode === null) launcher.kill();
    await closed;
    await fs.rm(folder, {recursive: true, force: true});
  });
  const argv = await until('fake Claude did not record its arguments', async () => {
    try { return JSON.parse(await fs.readFile(argvFile, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  });
  await fs.writeFile(stop, '');
  await closed;
  const settingsFile = path.join(directory, 'launch', started.runId + '.settings.json');
  return {job, argv, settingsFile, settings: await fs.readFile(settingsFile), ref};
}

for (const [label, ports, port] of [
  ['hookPort', {hookPort: 28460}, 28460],
  ['externalHookPort', {externalHookPort: 28461}, 28461],
]) test('DU3-01 managed launch with ' + label + ' keeps the hook settings bytes and arguments', async context => {
  const {job, argv, settingsFile, settings, ref} = await launchThroughOwner(context, ports);
  assert.equal(job.hookPort, port);
  assert.deepEqual(settings, Buffer.from(JSON.stringify(hookSettings({port, runtimeFile: job.runtimeFile}))));
  assert.deepEqual(argv, [...job.args, '--settings', settingsFile, '--mcp-config', ref.path]);
});

test('DU3-02 managed launch without any hook port still writes the private settings', async context => {
  const {job, argv, settingsFile, settings, ref} = await launchThroughOwner(context, {});
  assert.equal(Object.hasOwn(job, 'hookPort'), false);
  assert.equal(settings.toString('utf8'), '{"promptSuggestionEnabled":false}');
  assert.deepEqual(argv, [...job.args, '--settings', settingsFile, '--mcp-config', ref.path]);
});

test('DU3-03 private settings without a port are hookSettings without hooks', () => {
  const {hookSettingsForLaunch} = hookSettingsModule;
  const runtimeFile = path.join(import.meta.dirname, 'du3-runtime.json');
  assert.equal(typeof hookSettingsForLaunch, 'function');
  assert.deepEqual(hookSettingsForLaunch({port: 28460, runtimeFile}), hookSettings({port: 28460, runtimeFile}));
  for (const port of [undefined, null, 0]) {
    assert.deepEqual(hookSettingsForLaunch({port, runtimeFile}), withoutHooks(hookSettings({port: 28460, runtimeFile})));
  }
  assert.deepEqual(hookSettingsForLaunch({runtimeFile}), {promptSuggestionEnabled: false});
  const anchor = 'return {promptSuggestionEnabled:false,';
  const hook = `import {registerHooks} from 'node:module';
registerHooks({load(url,context,next){
 const loaded=next(url,context);
 if(url!==${JSON.stringify(pathToFileURL(hookSettingsFile).href)})return loaded;
 const source=String(loaded.source),changed=source.replace(${JSON.stringify(anchor)},${JSON.stringify(anchor + "futureNonHookKey:'du3',")});
 if(changed===source)throw Error('fixture missed hookSettings anchor');
 return {...loaded,source:changed};
}});`;
  const probe = `const {hookSettings,hookSettingsForLaunch}=await import(${JSON.stringify(pathToFileURL(hookSettingsFile).href)});
const runtimeFile=${JSON.stringify(runtimeFile)};
const {hooks,...nonHook}=hookSettings({port:28460,runtimeFile});
console.log(JSON.stringify({nonHook,portless:hookSettingsForLaunch({runtimeFile})}));`;
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript;base64,' + Buffer.from(hook).toString('base64'),
    '--input-type=module', '-e', probe], {encoding: 'utf8', windowsHide: true});
  assert.equal(result.status, 0, result.stderr);
  const {nonHook, portless} = JSON.parse(result.stdout);
  assert.deepEqual(nonHook, {promptSuggestionEnabled: false, futureNonHookKey: 'du3'});
  assert.deepEqual(portless, nonHook);
});
