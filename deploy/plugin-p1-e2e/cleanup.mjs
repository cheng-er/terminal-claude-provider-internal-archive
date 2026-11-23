import assert from 'node:assert/strict';
import {cleanupRoot, productionSnapshot} from './isolated-env.mjs';
import {writeCleanupHandoff} from './cleanup-handoff.mjs';

const [root, handoff, ...extra] = process.argv.slice(2);
assert(root && (handoff === undefined || handoff === '--egress-handoff') && extra.length === 0,
  'Usage: node cleanup.mjs <root> [--egress-handoff]');
try {
  const startedAt = Date.now();
  await cleanupRoot(root, event => {
    if (handoff && event.egress) {
      writeCleanupHandoff(root, startedAt, event.egress);
      console.log(JSON.stringify({egressHandoff: true, daemonLog: event.daemonLog}));
    } else console.log(JSON.stringify(event));
  });
  if (!handoff) console.log(JSON.stringify({production: productionSnapshot()}));
} catch (error) {
  console.error(JSON.stringify({code: error.code ?? null, message: error.message}));
  process.exitCode = error.code === 'EGRESS_BLOCKED' ? 2 : 1;
}
