// Test-side fake SDK module injection. The product no longer honours an
// environment dist override; historical suites redirect the exact sdk.mjs
// module URL to a fixture module instead of changing product code.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const SOURCE_SDK = path.resolve(import.meta.dirname, '../../stage/terminal-chat/sdk.mjs');

export function fakeSdkEnv(dist) {
  const target = path.join(dist, 'sdk.mjs');
  if (!fs.existsSync(target)) {
    fs.writeFileSync(
      target,
      [
        "import {DaemonClient} from './daemon-client.js';",
        "import {createPaseoApi} from './index.js';",
        'export {DaemonClient, createPaseoApi};',
        'export const MAX_EXPLICIT_AGENT_TITLE_CHARS = 60;',
        'export default {DaemonClient, createPaseoApi};',
        '',
      ].join('\n'),
    );
  }
  const loader = path.join(dist, 'sdk-loader.mjs');
  fs.writeFileSync(
    loader,
    [
      "import {registerHooks} from 'node:module';",
      `const source = ${JSON.stringify(pathToFileURL(SOURCE_SDK).href.toLowerCase())};`,
      `const target = ${JSON.stringify(pathToFileURL(target).href)};`,
      'registerHooks({',
      '  resolve(specifier, context, next) {',
      '    const result = next(specifier, context);',
      '    return String(result.url).toLowerCase() === source ? {...result, url: target, shortCircuit: true} : result;',
      '  },',
      '});',
      '',
    ].join('\n'),
  );
  return {
    NODE_OPTIONS: `--import=${pathToFileURL(loader).href}`,
    M5_FAKE_SDK: dist,
  };
}
