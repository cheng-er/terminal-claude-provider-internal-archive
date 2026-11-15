import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {BASE} from './engine.mjs';

const args = process.argv.slice(2);
let base = BASE;
let outFile = path.join(import.meta.dirname, 'candidate-manifest.json');
const sourceDir = path.resolve(import.meta.dirname, '../stage/terminal-chat');

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--base' && args[i + 1]) {
    base = args[++i];
  } else if (args[i] === '--out' && args[i + 1]) {
    outFile = path.resolve(args[++i]);
  } else {
    throw new Error(`Usage: node regen-candidate-manifest.mjs [--base <40-hex-sha>] [--out <path>]`);
  }
}

if (!/^[a-f0-9]{40}$/.test(base)) {
  throw new Error(`Invalid base commit SHA: ${base}`);
}

const files = {};
const entries = [];

function walk(dir) {
  for (const ent of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, ent.name);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink() || (st.isFile() && st.nlink !== 1)) {
      throw new Error(`Links forbidden in candidate source: ${full}`);
    }
    if (ent.isDirectory()) {
      walk(full);
    } else if (ent.isFile()) {
      const rel = path.relative(sourceDir, full).split(path.sep).join('/');
      entries.push({rel, full});
    } else {
      throw new Error(`Non-regular file in candidate source: ${full}`);
    }
  }
}

walk(sourceDir);
entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

for (const {rel, full} of entries) {
  const buf = fs.readFileSync(full);
  files[rel] = createHash('sha1').update(Buffer.from(`blob ${buf.length}\0`)).update(buf).digest('hex');
}

const output = JSON.stringify({base, files}, null, 2) + '\n';
fs.writeFileSync(outFile, output);
console.log(JSON.stringify({base, count: entries.length, outFile}));
