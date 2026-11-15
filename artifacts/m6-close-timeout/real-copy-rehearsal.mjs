// 用真实数据的副本完整演练 preflight → preview → apply → verify(离线)。
// 只读真实文件；所有写入都在 ROOT 副本里。进程/端口探测用桩（真实 Paseo 仍开着）。
// 用法：node real-copy-rehearsal.mjs <ToolRoot> <ROOT（必须不存在）>
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const [toolRoot, ROOT] = process.argv.slice(2);
if (!toolRoot || !ROOT || path.dirname(path.resolve(ROOT)).toLowerCase() !== path.resolve('D:/CCSwitch/tmp').toLowerCase() || !path.basename(ROOT).startsWith('ct-') || fs.existsSync(ROOT)) throw Error('usage: <ToolRoot> <ROOT-not-existing>');
for (const k of Object.keys(process.env)) if (/^(PASEO_|TERMINAL_CHAT_)/i.test(k)) delete process.env[k];
const home = process.env.USERPROFILE;
const ownerRoot=path.resolve(ROOT);
try {
const real = {
  install: 'D:\\CCSwitch\\RemoteAgent\\terminal-chat',
  state: 'D:\\CCSwitch\\RemoteAgent\\terminal-chat-state',
  privateRoot: 'D:\\CCSwitch\\RemoteAgent\\terminal-chat-private',
  settings: path.join(home, '.claude', 'settings.json'),
  config: path.join(home, '.paseo', 'config.json'),
};
const R = {
  install: path.join(ROOT, 'install'), state: path.join(ROOT, 'state'), privateRoot: path.join(ROOT, 'private'),
  settings: path.join(ROOT, 'home', 'settings.json'), config: path.join(ROOT, 'home', 'config.json'),
};
fs.mkdirSync(path.join(ROOT, 'home'), {recursive: true});
fs.cpSync(real.install, R.install, {recursive: true});
fs.cpSync(real.state, R.state, {recursive: true});
fs.copyFileSync(real.settings, R.settings);
fs.copyFileSync(real.config, R.config);

// Rewrite absolute paths inside copied JSON files (raw and JSON-escaped forms).
const pairs = [[real.state, R.state], [real.privateRoot, R.privateRoot], [real.settings, R.settings], [real.config, R.config], [real.install, R.install]];
const esc = s => s.split('\\').join('\\\\');
function rewrite(file) {
  let t = fs.readFileSync(file, 'utf8'); const before = t;
  for (const [a, b] of pairs) { t = t.split(esc(a)).join(esc(b)); t = t.split(a).join(b); t = t.split(a.split('\\').join('/')).join(b.split('\\').join('/')); }
  if (t !== before) fs.writeFileSync(file, t);
}
function walk(dir) { for (const e of fs.readdirSync(dir, {withFileTypes: true})) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else if (e.name.endsWith('.json')) rewrite(f); } }
walk(R.state); rewrite(R.settings); rewrite(R.config);

// Simulate what the user does in Paseo before quitting: this conversation and
// only the main conversation ends normally; close-timeout is untouched; Paseo exits, coordinator lock gone.
const reg = path.join(R.state, 'terminal-chat-registry');
const simulated = [];
for (const name of fs.readdirSync(path.join(reg, 'managed'))) {
  const f = path.join(reg, 'managed', name), j = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!['close-timeout', 'archived', 'closed', 'stopped', 'start-failed', 'recovery-missing'].includes(j.state)) { simulated.push([name, j.title, j.state + '→stopped']); j.state = 'stopped'; delete j.notice; fs.writeFileSync(f, JSON.stringify(j)); }
}
const bf = path.join(reg, 'bindings.json'), bj = JSON.parse(fs.readFileSync(bf, 'utf8'));
for (const [id, b] of Object.entries(bj.bindings ?? {})) if (!b.archived) { simulated.push(['binding ' + id, '', 'archived']); b.archived = true; }
fs.writeFileSync(bf, JSON.stringify(bj));
for (const name of fs.readdirSync(reg)) if (name.endsWith('.json') && name !== 'bindings.json') {
  const f = path.join(reg, name); let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { continue; }
  if (j.v === 1 && j.terminalId && !j.ended && !j.managedSessionId) { simulated.push(['registration ' + name, '', 'ended']); j.ended = true; j.endReason = 'prompt_input_exit'; fs.writeFileSync(f, JSON.stringify(j)); }
  if (j.v === 1 && j.terminalId && !j.ended && j.managedSessionId && name.startsWith('b0027ed6')) { simulated.push(['registration ' + name, '', 'ended']); j.ended = true; j.endReason = 'other'; fs.writeFileSync(f, JSON.stringify(j)); }
}
fs.rmSync(path.join(reg, 'coordinator.lock'), {force: true});
console.log('SIMULATED', JSON.stringify(simulated));

// Any real path left in copied JSON would let apply touch real files: refuse.
const leftovers = [];
(function scan(dir) { for (const e of fs.readdirSync(dir, {withFileTypes: true})) { const f = path.join(dir, e.name); if (e.isDirectory()) scan(f); else if (e.name.endsWith('.json')) { const t = fs.readFileSync(f, 'utf8').toLowerCase(); for (const p of [real.state, real.install + '\\', real.settings, real.config]) for (const v of [esc(p), p, p.split('\\').join('/')]) if (t.includes(v.toLowerCase())) leftovers.push(path.relative(ROOT, f)); } } })(ROOT);
const set = [...new Set(leftovers)];
console.log('LEFTOVER_REAL_PATHS', set.length);if(set.length)throw Error('REAL_PATH_LEFTOVER');

const spec = {
  home: path.join(ROOT,'home'), source: path.join(toolRoot, 'stage', 'terminal-chat'), install: R.install, state: R.state,
  registry: reg, oldRuntime: path.join(R.state, 'terminal-chat-runtime.json'), legacyManifest: path.join(R.state, 'backup-manifest.json'),
  settings: R.settings, config: R.config, backup: path.join(ROOT, 'backup'), evidence: path.join(ROOT, 'evidence'), privateRoot: R.privateRoot,
  paseoInstallRoot: 'C:\\Program Files\\Paseo', reviewedCli: path.join(toolRoot, 'artifacts', 'm6', 'integrated-ebb9', 'reviewed-cli.json'),
  nodePath: 'C:\\Program Files\\nodejs\\node.exe', claudePath: 'C:\\Program Files\\nodejs\\node_global\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
  claudeMinVersion: '2.1.323', httpsPort: 18470,
};
// Copy the real archived agent record verbatim; never fabricate its state.
const realAgent=path.join(home,'.paseo/agents/D-CCSwitch/ce565fc4-54c8-449b-a8ce-c1e3800c0e40.json');
const copyAgent=path.join(spec.home,'.paseo/agents/D-CCSwitch/ce565fc4-54c8-449b-a8ce-c1e3800c0e40.json');
fs.mkdirSync(path.dirname(copyAgent),{recursive:true});fs.copyFileSync(realAgent,copyAgent);
fs.mkdirSync(spec.evidence);
const m = await import(pathToFileURL(path.join(toolRoot, 'deploy', 'engine.mjs')).href);
const options = {existingServerNames: [], boundaries: {inventory: () => [], ports: () => ({listening: [], reserved: []})}};
const out = {};
async function step(name, fn) {
  try { const r = await fn(); out[name] = r; console.log('STEP', name, 'ok=' + r?.ok, r?.blockers ? JSON.stringify(r.blockers) : ''); return r; }
  catch (e) { console.log('STEP', name, 'THREW', e.code ?? e.message); out[name] = {threw: e.code ?? e.message}; return null; }
}
const resolveSpec={...spec,backup:path.join(ROOT,'resolve-backup'),evidence:path.join(ROOT,'resolve-evidence')};
const rp=await step('resolve-preview',()=>m.resolveCloseTimeout(resolveSpec,options));
if(!rp)throw Error('RESOLVE_PREVIEW_FAILED');
const rr=await step('resolve-apply',()=>m.resolveCloseTimeout(resolveSpec,{...options,apply:true,reviewHash:rp.reviewHash}));
if(!rr?.ok)throw Error('RESOLVE_APPLY_FAILED');
const pf = await step('preflight', () => m.preflight(spec, options));
if (!pf?.ok) { console.log(JSON.stringify(pf?.active ?? pf)); (()=>{throw Error('REHEARSAL_FAILED')})(); }
const pv = await step('preview', () => m.preview(spec, options));
if (!pv) (()=>{throw Error('REHEARSAL_FAILED')})();
console.log('PREVIEW codeFiles', pv.targets.codeFiles.length, 'port', pv.targets.runtime.nativeMcpHttpsPort, 'plugin', pv.targets.plugin.path);
const ap = await step('apply', () => m.apply(spec, {...options, apply: true, reviewHash: pv.reviewHash}));
if (!ap || ap.ok === false) (()=>{throw Error('REHEARSAL_FAILED')})();
const vf = await step('verify', () => m.verify(spec, options));
if (vf) console.log('VERIFY', JSON.stringify({ok: vf.ok, installedFiles: vf.installedFiles, certificateNotAfter: vf.certificateNotAfter}));
if(!vf?.ok)throw Error('VERIFY_FAILED');
} finally {
 if(fs.existsSync(ownerRoot)){const resolved=fs.realpathSync(ownerRoot);if(path.dirname(resolved).toLowerCase()!==path.resolve('D:/CCSwitch/tmp').toLowerCase()||!path.basename(resolved).startsWith('ct-')||fs.lstatSync(ownerRoot).isSymbolicLink())throw Error('UNSAFE_CLEANUP');fs.rmSync(resolved,{recursive:true,force:true});}
 console.log('COPY_ROOT_REMOVED',!fs.existsSync(ownerRoot));
}
