import fs from 'node:fs';
import path from 'node:path';

const source = path.resolve(import.meta.dirname, '../../../stage/terminal-chat');
const contracts = {
  S2: ['runtime/host-version-gate.ts', 'paseo-plugin.json'],
  S3: ['server/diagnostic-outlet.ts', 'server/error-classification.ts', 'server/explicit-read.ts'],
};

export function copyProductContract(root, rule) {
  for (const file of contracts[rule]) {
    const target = path.join(root, 'stage/terminal-chat', file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.copyFileSync(path.join(source, file), target);
  }
}
