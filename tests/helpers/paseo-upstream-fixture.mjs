import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const vendorVersionFile = new URL('../../stage/terminal-chat/vendor/VERSION.json', import.meta.url);
const fixturesDir = fileURLToPath(new URL('../fixtures/', import.meta.url));
export const upstreamServer = 'node_modules/@getpaseo/server/';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

export function loadPaseoUpstreamFixture(directory = fixturesDir) {
  try {
    const origin = readJson(path.join(directory, 'paseo-upstream-origin.json'));
    const version = readJson(vendorVersionFile).paseoVersion;
    if (origin.version !== version) throw Error('origin version differs from the vendor version');

    const root = path.join(directory, 'paseo-upstream', version);
    const hashes = origin.fileSha256;
    const rows = Object.entries(hashes);
    const file = name => {
      if (!Object.hasOwn(hashes, name)) throw Error('UPSTREAM_FIXTURE_MISMATCH: unreviewed file ' + name);
      return path.join(root, name);
    };
    let bytes = 0;
    for (const [name, expected] of rows) {
      if (name.split('/').some(part => !part || part === '.' || part === '..') || /[:\\]/.test(name)) {
        throw Error('invalid fixture path ' + name);
      }
      const contents = fs.readFileSync(file(name));
      if (sha256(contents) !== expected) throw Error('digest differs for ' + name);
      bytes += contents.length;
    }
    const treeHash = sha256(rows.map(([name, hash]) => name + ':' + hash).join('\n'));
    if (rows.length !== origin.files || bytes !== origin.bytes || treeHash !== origin.treeHash) {
      throw Error('source inventory differs');
    }
    if (readJson(file(upstreamServer + 'package.json')).version !== version) {
      throw Error('server package version differs from the vendor version');
    }
    return { version, file, url: name => pathToFileURL(file(name)).href, hashes };
  } catch (cause) {
    throw Object.assign(new Error('UPSTREAM_FIXTURE_MISMATCH: ' + cause.message, { cause }), {
      code: 'UPSTREAM_FIXTURE_MISMATCH',
    });
  }
}
