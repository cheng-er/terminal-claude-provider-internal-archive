import { readdir, open } from 'node:fs/promises';
import path from 'node:path';
import {configOptions} from './managed-contract.mjs';
import {retiredTerminalCommand} from './native-commands.mjs';
export {NativeCommands} from './native-commands.mjs';
export const SETTINGS_COMMANDS=Object.freeze(['model','effort','fast','config','settings','permissions','allowed-tools','output-style','theme','login','logout','terminal-setup','keybindings','privacy','privacy-settings','tui','statusline','vim','voice','memory','mcp','plugin','plugins','sandbox','auto-mode-setup','autocompact','focus','scroll-speed','import','setup-bedrock','setup-vertex','skills','update-config','remote-env','chrome','web-setup','design-login','advisor']);
export const SETTINGS_NOTICE='此命令会修改全局设置，未转发。请在终端运行，或使用 Paseo 选项。';
const slash=text=>{const m=String(text).replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'').trimStart().match(/^\/([a-z-]+)(?=\s|$)([\s\S]*)$/i);return m?{command:m[1].toLowerCase(),value:m[2].trim()}:null;};
export function routeSettingsCommand(text){const r=slash(text);return r&&SETTINGS_COMMANDS.includes(r.command)?{destination:'settings',...r}:null;}
// Bare forms only. /model and /effort retain the existing pending-option/help path.
// Sources and conditional cases are documented in m5-3e-command-sources.json.
export const MENU_COMMANDS=Object.freeze(['advisor','agents','autocompact','config','settings','export','hooks','import','mcp','memory','permissions','allowed-tools','plugin','remote-env','resume','release-notes','theme','help','skills','status','sandbox','artifacts','rate-limit-options','tasks','bashes','diff','install-github-app']);
export const ALWAYS_MENU_COMMANDS=Object.freeze(['rewind','checkpoint','undo','teleport','tp','bug','share','feedback','copy','usage-credits','extra-usage']);
export const MENU_NOTICE='这个命令会在终端里打开菜单，聊天里没法操作。请使用支持的带参数写法。';
export const RESUME_NOTICE='请从 Paseo 历史对话里打开要继续的对话，发一条消息就会接着聊。';
export const PARAMETER_FORMS=Object.freeze({config:'/config key=value',fast:'/fast on|off',focus:'/focus …','output-style':'/output-style …',advisor:'/advisor …',autocompact:'/autocompact …',mcp:'/mcp reconnect|enable|disable …',import:'/import …','auto-mode-setup':'/auto-mode-setup …','update-config':'/update-config …'});
export const forwardNotice=text=>slash(text)?.command==='fast'?'正在转发 /fast。它会修改全局设置，并在后续对话生效。':'';
export function commandNotice(route){return route.destination==='resume'?RESUME_NOTICE:PARAMETER_FORMS[route.command]?`这个命令在终端里需要选择，聊天里没法操作。请改用 ${PARAMETER_FORMS[route.command]}。`:route.destination==='menu'?MENU_NOTICE:SETTINGS_NOTICE;}
export function routeCommand(text,{managed=false}={}){const r=slash(text);if(!r)return null;if(r.command==='resume'&&managed)return {destination:'resume',...r};if(PARAMETER_FORMS[r.command]){const allowed=r.command==='fast'?/^(on|off)$/i.test(r.value):r.command==='mcp'?/^(reconnect|enable|disable)(?:\s|$)/i.test(r.value):r.command==='config'?/^\S+=\S[\s\S]*$/.test(r.value):!!r.value;if(allowed)return null;if(!managed&&!r.value&&MENU_COMMANDS.includes(r.command))return null;return {destination:'menu',...r};}if(ALWAYS_MENU_COMMANDS.includes(r.command)||(!r.value&&MENU_COMMANDS.includes(r.command)))return managed?{destination:'menu',...r}:null;return routeSettingsCommand(text);}
export async function handleSettingsCommand(route,managed){
 if(!managed||!['model','effort'].includes(route.command))return {notice:SETTINGS_NOTICE};
 const option=configOptions(managed.options).find(o=>o.id===route.command),choices='可选值：'+option.options.map(o=>o.value).join('、');
 if(!route.value||!option.options.some(o=>o.value===route.value))return {notice:`/${route.command} ${choices}。请带一个有效值；不会送入终端。`};
 const response=await managed.set(route.command,route.value);return {...response,notice:response.notice??'已保存选项，下一条消息生效'};
}

export const COMMANDS_SOURCE = 'https://code.claude.com/docs/en/interactive-mode#commands';
export const COMMANDS_REFERENCE = 'https://code.claude.com/docs/en/commands';
export const APPROVED_BUILTINS = Object.freeze(['compact', 'context', 'usage']);
const builtins = { compact: '压缩当前上下文', context: '查看上下文占用', usage: '查看用量' };
const bridge = { 'restart-terminal': '重启终端' };
const validName = name => /^[\p{L}\p{N}_-]+$/u.test(name);

function scalar(value) {
  value = value.trim();
  if (!value) return undefined;
  if (value.startsWith('"')) {
    const end = value.match(/^"(?:[^"\\]|\\.)*"/u)?.[0];
    if (!end || !/^(?:\s*#.*)?$/.test(value.slice(end.length))) throw new SyntaxError('Invalid quoted description');
    return JSON.parse(end);
  }
  if (value.startsWith("'")) {
    const match = value.match(/^'((?:[^']|'')*)'(?:\s*#.*)?$/u);
    if (!match) throw new SyntaxError('Invalid quoted description');
    return match[1].replaceAll("''", "'");
  }
  if (/^[\[\]{&*!]/.test(value)) throw new SyntaxError('Description must be a scalar string');
  return value.replace(/\s+#.*$/, '').trim();
}

// Accepts an async iterable of lines. It stops at the closing frontmatter marker,
// so callers can prove no command body was consumed. YAML is never evaluated.
export async function readFrontmatterDescription(lines) {
  let first = true, closed = false, found = false, description, block, blockLines = [], bytes = 0;
  const flush = () => {
    if (!block) return;
    const nonempty = blockLines.filter(line => line.trim());
    const indent = nonempty.length ? Math.min(...nonempty.map(line => line.match(/^\s*/)[0].length)) : 0;
    const stripped = blockLines.map(line => line.slice(indent));
    description = block[0] === '>' ? stripped.join(' ').trim() : stripped.join('\n');
    block = undefined; blockLines = [];
  };
  for await (let line of lines) {
    bytes += Buffer.byteLength(line, 'utf8') + 1;
    if (bytes > 65536) throw new RangeError('Frontmatter exceeds 64 KiB');
    if (first) { first = false; if (line.replace(/^\uFEFF/, '') !== '---') return undefined; continue; }
    if (line === '---' || line === '...') { flush(); closed = true; break; }
    if (block && (/^\s/.test(line) || !line)) { blockLines.push(line); continue; }
    flush();
    const match = line.match(/^description:\s*(.*)$/);
    if (!match) continue;
    if (found) throw new SyntaxError('Duplicate frontmatter description');
    found = true;
    if (/^[>|][-+]?\s*(?:#.*)?$/.test(match[1])) block = match[1].trim();
    else description = scalar(match[1]);
  }
  if (first) return undefined;
  if (!closed) throw new SyntaxError('Unclosed frontmatter');
  return description;
}

async function* fileLines(filename) {
  const handle = await open(filename, 'r');
  const byte = Buffer.alloc(1); let line = [], total = 0;
  try {
    // Single-byte reads deliberately prevent read-ahead into the command body.
    while (true) {
      const { bytesRead } = await handle.read(byte, 0, 1, null);
      if (!bytesRead) { if (line.length) yield Buffer.from(line).toString('utf8').replace(/\r$/, ''); break; }
      if (++total > 65536) throw new RangeError('Frontmatter exceeds 64 KiB');
      if (byte[0] === 10) { yield Buffer.from(line).toString('utf8').replace(/\r$/, ''); line = []; }
      else line.push(byte[0]);
    }
  } finally { await handle.close(); }
}

async function listEntries(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.map(e => ({ name: e.name, kind: e.isSymbolicLink() ? 'symlink' : e.isDirectory() ? 'directory' : e.isFile() ? 'file' : 'other' }));
}

export async function discoverCommands({ userCommandsDir, projectCommandsDir, homeDir, cwd, managed=false, approvedBuiltins = APPROVED_BUILTINS } = {}, deps = {}) {
  const list = deps.listEntries ?? listEntries, read = deps.readDescription ?? (file => readFrontmatterDescription(fileLines(file)));
  if (!Array.isArray(approvedBuiltins) || approvedBuiltins.some(name => !APPROVED_BUILTINS.includes(name))) throw new TypeError('Built-in command is not in the approved documented subset');
  const commands = new Map();
  const errors = [];
  for (const [name, description] of Object.entries(bridge)) commands.set(name, { name, description: `对话处理 · ${description}`, destination: 'bridge', source: 'bridge' });
  for (const name of approvedBuiltins) commands.set(name, { name, description: `送入终端 · ${builtins[name]}`, destination: 'terminal', source: COMMANDS_REFERENCE });
  const reserved = new Set([...Object.keys(bridge), ...APPROVED_BUILTINS,...SETTINGS_COMMANDS,...MENU_COMMANDS,...ALWAYS_MENU_COMMANDS]);
  function report(file, error) {
    const name = error?.name ?? 'Error';
    const detail = { file, name, code: error?.code ?? name, message: error?.message ?? String(error) };
    errors.push(detail);
    if (typeof deps.onError === 'function') deps.onError({ ...detail });
  }
  async function scan(directory, prefix = '', depth = 0, optional = false) {
    let entries;
    try {
      if (depth > 16) throw new RangeError('Command directory nesting exceeds 16');
      entries = await list(directory);
    } catch (error) {
      if (!optional || error?.code !== 'ENOENT') report(directory, error);
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.kind === 'directory' && validName(e.name)) await scan(path.join(directory, e.name), prefix + e.name + ':', depth + 1);
      if (e.kind !== 'file' || !e.name.endsWith('.md')) continue;
      const stem = e.name.slice(0, -3), name = prefix + stem;
      if (!validName(stem) || reserved.has(name) || retiredTerminalCommand(name)) continue;
      const file = path.join(directory, e.name);
      let description;
      try {
        description = await read(file);
        if (description !== undefined && typeof description !== 'string') throw new TypeError('Command description must be a string');
      } catch (error) {
        report(file, error);
        continue;
      }
      commands.set(name, { name, description: `送入终端 · ${description || '自定义命令'}`, destination: 'terminal', source: file });
    }
  }
  const user = userCommandsDir ?? (homeDir ? path.join(homeDir, '.claude', 'commands') : undefined);
  const project = projectCommandsDir ?? (cwd ? path.join(cwd, '.claude', 'commands') : undefined);
  if (user) await scan(user, '', 0, userCommandsDir == null && list === listEntries);
  if (project) await scan(project, '', 0, projectCommandsDir == null && list === listEntries);
  const listValue = [...commands.values()];
  return {
    get commands() { return structuredClone(listValue); },
    get errors() { return structuredClone(errors); },
    get update() { return { sessionUpdate: 'available_commands_update', availableCommands: listValue.map(({ name, description }) => ({ name, description })) }; },
    route(text) {
      const settings=routeCommand(text,{managed});if(settings)return settings;
      if (typeof text !== 'string' || /[\r\n\u0000-\u001f\u007f]/.test(text)) return null;
      const match = text.match(/^\/([^\s]+)(?: +(.*))?$/u), entry = match && commands.get(match[1]);
      if (!entry) return null;
      if (entry.destination === 'bridge') return match[2] ? null : { destination: 'bridge', command: entry.name };
      return { destination: 'terminal', text };
    },
  };
}
