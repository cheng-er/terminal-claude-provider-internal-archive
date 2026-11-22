import fs from 'node:fs';
import path from 'node:path';
import {sha} from '../../deploy/platform.mjs';
import {PLUGIN_ID} from '../../deploy/paseo-plugin-cli.mjs';

export function withoutOwnedGlobalHooks(spec) {
  const settings = {hooks: {Notification: [{hooks: [{type: 'command', command: 'echo user-hook', timeout: 5}]}]}};
  fs.writeFileSync(spec.settings, JSON.stringify(settings));
}

export function withPluginsEnabled(spec) {
  const config = JSON.parse(fs.readFileSync(spec.config, 'utf8'));
  config.pluginsEnabled = true;
  fs.writeFileSync(spec.config, JSON.stringify(config));
}

export function legacyHistoryInput(spec) {
  const sourceRoot = path.join(spec.state, 'legacy-snapshot');
  const archiveParent = path.join(spec.state, 'legacy-archive');
  fs.mkdirSync(sourceRoot, {recursive: true});
  fs.mkdirSync(archiveParent, {recursive: true});
  const manifest = JSON.stringify({v: 1, entries: []});
  fs.writeFileSync(path.join(sourceRoot, 'manifest.json'), manifest);
  return {sourceRoot, archiveParent, sourceDigest: sha(manifest)};
}

export function gitInstallPath(spec, uuid) {
  return path.join(spec.home, 'plugins', PLUGIN_ID, uuid, 'checkout', ...spec.pluginPath.split('/'));
}

export function checkoutCandidate(spec, uuid) {
  const installPath = gitInstallPath(spec, uuid);
  fs.cpSync(spec.source, installPath, {recursive: true});
  return installPath;
}
