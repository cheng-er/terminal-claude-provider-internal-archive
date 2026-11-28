// Prepare the shadow plugin directory from a reviewed terminal-chat source tree.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {stampInstanceFile} from './stamp-instance.mjs';

const stage = path.resolve(import.meta.dirname, '..');
const pluginFiles = ['sdk.mjs', 'vendor-version.mjs', 'vendor-sync.mjs', 'provisional-title.mjs'];

export function stagePlugin(source, destination) {
  const root = fs.realpathSync(source);
  const out = path.resolve(destination);
  const relative = path.relative(root, out);
  if (relative === '' || (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep))) {
    throw Error('Plugin destination must be outside the source tree');
  }
  fs.mkdirSync(out);
  fs.cpSync(root, out, {
    recursive: true,
    filter(file) {
      const name = path.relative(root, file).split(path.sep).join('/');
      return name !== 'node_modules' &&
        name !== 'tools/plugin-files' &&
        name !== 'tools/stage-plugin.mjs' &&
        name !== stampInstanceFile &&
        name !== '.instance-nonce.json' &&
        name !== 'server/trusted-roots-location.ts' &&
        name !== 'server/legacy-history' &&
        name !== 'vendor/node_modules' &&
        (!name.startsWith('provider/') || name === 'provider/icon.svg');
    },
  });
  // The installed root's existing bridge, coordinator and hooks all resolve
  // these local entry points. Their r7b counterparts stay in the deploy tree.
  for (const file of pluginFiles) {
    fs.copyFileSync(path.join(root, 'tools/plugin-files', file), path.join(out, file));
  }
  const pluginManifest = path.join(out, 'paseo-plugin.json');
  const plugin = JSON.parse(fs.readFileSync(pluginManifest, 'utf8'));
  if (plugin.build) {
    delete plugin.build;
    fs.writeFileSync(pluginManifest, JSON.stringify(plugin, null, 2) + '\n');
  }
  const packageFile = path.join(out, 'package.json');
  if (fs.existsSync(packageFile)) {
    const manifest = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    if (Object.hasOwn(manifest.scripts ?? {}, 'freeze:legacy-history')) {
      delete manifest.scripts['freeze:legacy-history'];
      fs.writeFileSync(packageFile, JSON.stringify(manifest, null, 2) + '\n');
    }
  }
  const vendorFile = path.join(out, 'vendor', 'VERSION.json');
  const {entries, packages, excludedOptionalPeers, ...vendor} = JSON.parse(fs.readFileSync(vendorFile, 'utf8'));
  vendor.sdkArtifact = 'sdk/manifest.json';
  vendor.files = Object.fromEntries(Object.entries(vendor.files).filter(([name]) => !name.startsWith('node_modules/')));
  fs.writeFileSync(vendorFile, JSON.stringify(vendor, null, 2) + '\n');
  return out;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [destination, source = stage] = process.argv.slice(2);
  if (!destination) throw Error('Usage: node tools/stage-plugin.mjs <new directory> [source stage directory]');
  console.log(stagePlugin(source, destination));
}
