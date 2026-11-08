// Paseo CLI wrapper for the isolated listen test daemon (home ./paseo-home). Usage: node cli.mjs <args...>
import { spawnSync } from 'node:child_process'; import path from 'node:path';
const home = path.join(import.meta.dirname, '../../paseo-home-r4');
export function cli(args) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', PASEO_NODE_ENV: 'production' };
  for (const k of Object.keys(env)) if (k.startsWith('PASEO_') && k !== 'PASEO_NODE_ENV') delete env[k];
  const r = spawnSync('C:/Program Files/Paseo/Paseo.exe', ['--disable-warning=DEP0040', 'C:/Program Files/Paseo/resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js', 'node-script', 'C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/cli/dist/index.js', ...args, '--home', home, '--json'], { env, encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 8e6 });
  let json = null; try { json = JSON.parse(r.stdout); } catch {}
  return { status: r.status, json, out: json ? undefined : r.stdout?.slice(0, 2000), err: r.stderr?.slice(0, 1000) };
}
if (process.argv[1] === import.meta.filename) console.log(JSON.stringify(cli(process.argv.slice(2)), null, 1));
