// Locked Node SDK artifact. tools/build-sdk.mjs builds sdk/ from
// package-lock.json; production loads exactly that committed artifact and
// never runs npm or honours an arbitrary dist override.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export const artifactRoot = path.join(import.meta.dirname, 'sdk');
export const artifactManifest = path.join(artifactRoot, 'manifest.json');
const clientEntry = 'node_modules/@getpaseo/client/dist/daemon-client.js';
const apiEntry = 'node_modules/@getpaseo/client/dist/index.js';

function entryUrl(root, relative) {
  const file = path.join(root, relative);
  if (!fs.existsSync(file)) throw Error(`SDK artifact entry missing: ${file}; reinstall the reviewed plugin artifact.`);
  return pathToFileURL(file).href;
}

export async function loadSdkFrom(root) {
  const [daemon, api] = await Promise.all([
    import(entryUrl(root, clientEntry)),
    import(entryUrl(root, apiEntry)),
  ]);
  return {DaemonClient: daemon.DaemonClient, createPaseoApi: api.createPaseoApi};
}

const sdk = await loadSdkFrom(artifactRoot);
export const {DaemonClient, createPaseoApi} = sdk;
export default sdk;
