import fs from 'node:fs';
import childProcess from 'node:child_process';
import { register, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function denyPath(value, cwd = process.cwd()) {
  if (value instanceof URL) value = value.href;
  if (Buffer.isBuffer(value)) value = value.toString();
  if (typeof value !== 'string') return;

  let decoded = value;
  if (/^file:/i.test(value)) {
    try { decoded = fileURLToPath(value, { windows: true }); }
    catch { return; }
  } else {
    decoded = value.replace(/%20/gi, ' ');
  }
  const windows = decoded.replace(/\//g, '\\')
    .replace(/^\\+(?=[a-z]:)/i, '')
    .replace(/^\\\\\?\\(?=[a-z]:)/i, '');
  const candidate = path.win32.resolve(cwd, windows).toLowerCase();
  const install = 'c:\\program files\\paseo';
  if (candidate === install || candidate.startsWith(install + '\\')) {
    throw Object.assign(new Error('PASEO_INSTALL_ACCESS: ' + value), { code: 'PASEO_INSTALL_ACCESS' });
  }
}

function wrap(api, name, check) {
  const original = api[name];
  const guarded = function (...args) {
    check(...args);
    return Reflect.apply(original, this, args);
  };
  Object.assign(guarded, original);
  if (typeof original.native === 'function') {
    guarded.native = function (file, ...args) {
      denyPath(file);
      return Reflect.apply(original.native, this, [file, ...args]);
    };
  }
  api[name] = guarded;
}

const operations = ['access', 'exists', 'lstat', 'open', 'opendir', 'readFile',
  'readdir', 'readlink', 'realpath', 'stat', 'statfs', 'writeFile', 'appendFile',
  'mkdir', 'unlink', 'rm', 'rmdir', 'truncate'];
for (const api of [fs, fs.promises]) {
  for (const name of [...operations, ...operations.map(name => name + 'Sync'),
    'createReadStream', 'createWriteStream', 'watch', 'watchFile']) {
    if (typeof api[name] === 'function') wrap(api, name, input => denyPath(input));
  }
  for (const name of ['copyFile', 'cp', 'link', 'rename', 'symlink']) {
    for (const method of [name, name + 'Sync']) {
      if (typeof api[method] === 'function') wrap(api, method, (from, to) => {
        denyPath(from);
        denyPath(to);
      });
    }
  }
}

for (const name of ['exec', 'execSync', 'execFile', 'execFileSync', 'fork', 'spawn', 'spawnSync']) {
  wrap(childProcess, name, (file, args, options) => {
    const cwd = (Array.isArray(args) ? options : args)?.cwd;
    denyPath(cwd);
    for (const argument of [file, ...(Array.isArray(args) ? args : [])]) {
      denyPath(argument, typeof cwd === 'string' ? cwd : undefined);
      for (const match of argument?.matchAll?.(/c:[/\\]+program(?: |%20)files[/\\]+paseo(?=[/\\'"\s]|$)/gi) ?? []) {
        denyPath(match[0]);
      }
    }
  });
}
syncBuiltinESMExports();

const hook = [
  "import path from 'node:path';",
  "import { fileURLToPath } from 'node:url';",
  'const denyPath = ' + denyPath.toString() + ';',
  'export async function resolve(specifier, context, nextResolve) {',
  '  denyPath(specifier);',
  "  if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {",
  '    denyPath(new URL(specifier, context.parentURL));',
  '  }',
  '  const result = await nextResolve(specifier, context);',
  '  denyPath(result.url);',
  '  return result;',
  '}',
].join('\n');
register('data:text/javascript,' + encodeURIComponent(hook), import.meta.url);
