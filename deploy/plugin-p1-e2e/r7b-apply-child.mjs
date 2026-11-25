import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {blocked, checkOrdinaryPath, inRoot, readScopedJson, requireIsolatedProfile, validateSpecPaths} from './isolated-env-ext.mjs';

async function run() {
  const [root, tool, file, revision, ...extra] = process.argv.slice(2);
  const env = {root, home: path.join(root, 'home')};
  requireIsolatedProfile(env);
  if (extra.length || !/^[a-f0-9]{40}$/.test(revision ?? '') || !inRoot(root, tool) ||
      path.relative(path.join(root, 'r7b-tool'), tool) !== '') throw blocked('E2E_TOOL_INPUT');
  const spec = readScopedJson(env, file);
  validateSpecPaths(env, spec, {rehearsal: true, checkPath: checkOrdinaryPath});
  if (fs.existsSync(spec.claudePath)) throw blocked('E2E_CLAUDE_PRESENT');
  const entry = path.join(tool, 'deploy/engine.mjs');
  checkOrdinaryPath(entry);
  const engine = await import(pathToFileURL(entry).href);
  const options = {rehearsal: true, existingServerNames: [], boundaries: {
    inventory: () => [], ports: () => ({listening: [], reserved: []}),
  }};
  const staged = {...spec, settings: spec.settings + '.candidate', legacyManifest: spec.legacyManifest + '.candidate'};
  validateSpecPaths(env, staged, {rehearsal: true, checkPath: checkOrdinaryPath});
  const manifest = readScopedJson(env, spec.legacyManifest);
  const bytes = fs.readFileSync(staged.settings);
  const settingsSha256 = createHash('sha256').update(bytes).digest('hex');
  const stagedManifest = {...manifest, targets: manifest.targets.map(target => target === spec.settings ? staged.settings : target)};
  if (fs.existsSync(spec.settings)) throw blocked('E2E_R7B_SETTINGS_EXISTS');
  fs.writeFileSync(staged.legacyManifest, JSON.stringify(stagedManifest) + '\n', {flag: 'wx'});
  let before;
  try {
    before = await engine.preflight(staged, options);
  } finally {
    fs.unlinkSync(staged.legacyManifest);
  }
  if (!before.ok) return {preflight: before};
  if (before.globalHooks?.state !== 'present' || before.globalHooks.entries?.length !== 6 || !before.globalHooks.entries.every(row => row.present)) {
    throw blocked('E2E_R7B_GENERATED_HOOKS');
  }
  fs.renameSync(staged.settings, spec.settings);
  if (!fs.readFileSync(spec.settings).equals(bytes)) throw blocked('E2E_R7B_READBACK', spec.settings);
  const preflight = await engine.preflight(spec, options);
  if (!preflight.ok) return {preflight};
  if (!isDeepStrictEqual(preflight.globalHooks, before.globalHooks)) throw blocked('E2E_R7B_GENERATED_HOOKS');
  const globalSettings = {source: revision + ':stage/terminal-chat/hook-settings.mjs', sha256: settingsSha256,
    beforePublish: before.globalHooks, afterPublish: preflight.globalHooks};
  try {
    const preview = await engine.preview(spec, options);
    const apply = await engine.apply(spec, {...options, reviewHash: preview.reviewHash});
    return {preflight: {ok: true}, globalSettings, preview: {reviewHash: preview.reviewHash}, apply: {ok: apply.ok, status: apply.status}};
  } catch (error) {
    return {preflight: {ok: true}, globalSettings, error: {code: error.code ?? 'E2E_R7B_REHEARSAL', message: error.message}};
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  try {
    const result = await run();
    process.stdout.write(JSON.stringify(result) + '\n');
    if (!result.apply?.ok) process.exitCode = 2;
  } catch (error) {
    process.stdout.write(JSON.stringify({error: {code: error.code ?? 'E2E_R7B_REHEARSAL', message: error.message}}) + '\n');
    process.exitCode = 2;
  }
}
