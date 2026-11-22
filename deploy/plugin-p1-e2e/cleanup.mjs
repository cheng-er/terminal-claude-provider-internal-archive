import assert from 'node:assert/strict';
import {cleanupRoot, productionSnapshot} from './isolated-env.mjs';

assert.equal(process.argv.length, 3, 'Usage: node cleanup.mjs <root>');
try {
  await cleanupRoot(process.argv[2], event => console.log(JSON.stringify(event)));
  console.log(JSON.stringify({production: productionSnapshot()}));
} catch (error) {
  console.error(JSON.stringify({code: error.code ?? null, message: error.message}));
  process.exitCode = error.code === 'EGRESS_BLOCKED' ? 2 : 1;
}
