import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openIsolatedEnv} from './isolated-env.mjs';
import {blocked, requireIsolatedProfile} from './isolated-env-ext.mjs';
import {checkoutEntry, measurementGuard} from './measure-hs.mjs';

export function timingStatistics(values) {
  if (values.length === 0 || values.some(value => !Number.isFinite(value))) throw new RangeError('Invalid timing samples');
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = rank => sorted[Math.ceil(sorted.length * rank) - 1];
  return {p50: percentile(0.50), p95: percentile(0.95), max: sorted.at(-1)};
}

export function openBreakdown(pin, refused) {
  if (pin.length !== refused.length) throw new RangeError('Mismatched timing samples');
  const sum = samples => samples.reduce((total, value) => total + value, 0);
  return {pin: timingStatistics(pin), refused: timingStatistics(refused),
    estimatedHost: timingStatistics(refused.map((value, i) => value - pin[i])),
    daemonWaitFraction: sum(pin) / sum(refused), method: 'paired-sample-subtraction'};
}

async function measure(env, checkout) {
  const source = checkoutEntry(env, checkout, 'server/transport.mjs');
  const {bridgeConnector} = await import(pathToFileURL(source).href);
  const samples = [];
  for (let index = 0; index < 10; index++) {
    const before = measurementGuard(env);
    const launch = {command: process.execPath, env: process.env, args: ['-e', 'process.stdin.resume()', '--']};
    const connect = bridgeConnector(launch, {}, {close() {}}, {isCapabilityProbe: () => false});
    const start = performance.now();
    try {
      await connect();
      samples.push(performance.now() - start);
    } finally {
      await connect.shutdown(true);
    }
    if (measurementGuard(env) !== before) throw blocked('BLOCKED', 'agents changed during DG pin measurement');
  }
  return {code: 'NEEDS_CONTEXT', pin: timingStatistics(samples), samples,
    reason: 'The product performs the permissions rejection inside bridge.mjs, which this measurement may not start.'};
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  try {
    const [root, checkout] = process.argv.slice(2);
    requireIsolatedProfile({root});
    console.log(JSON.stringify(await measure(openIsolatedEnv(root), checkout)));
  } catch (error) {
    console.log(JSON.stringify({error: {code: error.code, message: error.message}}));
    process.exitCode = 2;
  }
}
