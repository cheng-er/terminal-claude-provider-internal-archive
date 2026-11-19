import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';

const directory = import.meta.dirname;
const entry = 'node_modules/typescript/lib/typescript.js';
const version = '5.9.3';
const integrity = 'sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==';
const entryHash = '3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675';
const install = 'npm ci --prefix deploy/plugin-p1';

function fail(reason) {
  const error = new Error('local TypeScript: ' + reason + '. Run ' + install);
  error.code = 'P1_PARSER';
  throw error;
}

function localFile(name) {
  const file = path.join(directory, name);
  if (!fs.existsSync(file)) fail('missing ' + name);
  if (fs.realpathSync(file) !== path.join(fs.realpathSync(directory), name)) fail('linked ' + name);
  return file;
}

function json(name) {
  const file = localFile(name);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('invalid ' + name);
  }
}

function loadParser() {
  const manifest = json('package.json');
  const lock = json('package-lock.json').packages;
  const installed = json('node_modules/typescript/package.json');
  const receipt = json('node_modules/.package-lock.json').packages;
  if (manifest.devDependencies?.typescript !== version || lock?.['']?.devDependencies?.typescript !== version ||
      installed.version !== version) fail('version mismatch');
  for (const packages of [lock, receipt]) {
    const record = packages?.['node_modules/typescript'];
    if (record?.version !== version || record.integrity !== integrity) fail('lock version or integrity mismatch');
  }
  const file = localFile(entry);
  if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== entryHash) fail('entry digest mismatch');
  const parser = createRequire(import.meta.url)(file);
  if (parser.version !== version) fail('runtime version mismatch');
  return parser;
}

export default loadParser();
